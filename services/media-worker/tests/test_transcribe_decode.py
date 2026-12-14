"""Check that the worker decodes and writes markers beyond 48 seconds."""
from __future__ import annotations

import json
import wave
from types import SimpleNamespace

import numpy as np
import pytest

from ao_worker import transcribe
from ao_worker.jobs import Job, JobContext


@pytest.mark.parametrize("return_text", [False, True], ids=["files", "return-text"])
def test_transcribe_keeps_late_audio_markers(tmp_path, monkeypatch, return_text):
    rate = 16000
    duration = 90
    markers = [(12, 4096, "early"), (52, 8192, "after 48"), (75, 16384, "late")]
    # Half-second square waves with distinct amplitudes, separated by silence.
    tone = np.tile(np.repeat([1, -1], 20), rate // 80)
    pcm = np.zeros(duration * rate, dtype="<i2")
    for second, amplitude, _ in markers:
        first = second * rate
        pcm[first:first + len(tone)] = amplitude * tone
    src = tmp_path / "markers.wav"
    with wave.open(str(src), "wb") as wav:
        wav.setparams((1, 2, rate, 0, "NONE", "not compressed"))
        wav.writeframes(pcm.tobytes())

    received = []

    class MarkerModel:
        def transcribe(self, audio, **_options):
            # Read the marker offsets from the actual samples supplied to the model.
            magnitude = np.abs(audio)
            for _, amplitude, label in markers:
                samples = np.flatnonzero(magnitude == amplitude / 32768)
                if samples.size:
                    assert samples.size == len(tone), label
                    received.append((samples[0] / rate, (samples[-1] + 1) / rate, label))
            segments = (
                SimpleNamespace(start=start, end=end, text=label, avg_logprob=-0.1,
                                no_speech_prob=0.0, compression_ratio=1.0, words=None)
                for start, end, label in received
            )
            return segments, SimpleNamespace(language="en")

    monkeypatch.setattr(transcribe, "_load_model", lambda *_args: MarkerModel())
    out = tmp_path / "out"
    params = {"language": "en", "returnText": return_text}
    job = Job("decode-markers", "audio.transcribe", str(src), str(out), params)
    result = transcribe.run(job, JobContext(job))

    expected = [(second, second + 0.5, label) for second, _, label in markers]
    assert received == expected, "markers at model input"
    assert result["meta"]["durationSec"] == duration
    if return_text:
        assert set(tmp_path.iterdir()) == {src}
        segments_text = result["texts"]["segments.json"]
        vtt = result["texts"]["transcript.vtt"]
    else:
        segments_text = (out / "segments.json").read_text(encoding="utf-8")
        vtt = (out / "transcript.vtt").read_text(encoding="utf-8")
    segments = json.loads(segments_text)
    assert [(seg["start"], seg["end"], seg["text"]) for seg in segments] == expected
    for second, _, label in markers:
        minute, sec = divmod(second, 60)
        ts = f"00:{minute:02d}:{sec:02d}"
        assert f"{ts}.000 --> {ts}.500\n{label}\n" in vtt
