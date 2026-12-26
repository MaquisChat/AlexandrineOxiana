"""FR-1051: the sound of a recording is read to the end of its file, past damaged places, with every sound at its time.

The files are made here with the media library itself (PyAV): a short tone every two seconds, each at a pitch of its
own, coded the way phones, recorders and sites code sound. A damaged file is such a file with the bytes of some of its
coded packets overwritten; joined files are the bytes of two files one after the other, as `cat` joins them. What the
transcription hears is taken where the sound reaches the speech model, so the tests do not depend on how it is read."""
from __future__ import annotations

import logging
import random
import socket
import threading
import time
import wave
from fractions import Fraction
from pathlib import Path
from types import SimpleNamespace

import av
import numpy as np
import pytest

from ao_worker import sound, transcribe
from ao_worker.jobs import Job, JobCancelled, JobContext, JobError

RATE = transcribe.SAMPLE_RATE

# ---------- making recordings ----------


def tones(seconds: int) -> list[tuple[float, int]]:
    """(second it begins, pitch) of the tones in a recording of so many seconds: one every two seconds, each higher."""
    return [(float(s), 400 + 100 * k) for k, s in enumerate(range(1, seconds, 2))]


def make(path: Path, codec: str, rate: int, *, layout: str = "mono", seconds: int = 12, fmt: str | None = None, picture: str | None = None,
         options: dict | None = None, late: float = 0.0, left_out: tuple[float, float] = (0.0, 0.0), jump: tuple[float, float] | None = None,
         right: float = 1.0) -> Path:
    """A recording with `tones(seconds)`. `late`: its sound begins so much after its picture; `left_out`: the sound between
    these seconds is not in the file; `jump` (at, by): from second `at` on, the time stamps are `by` seconds later;
    `right`: the right channel is so many times the left one."""
    t = np.arange(seconds * rate) / rate
    curve = np.zeros(len(t))
    for begin, pitch in tones(seconds):
        on = (t >= begin) & (t < begin + 0.4)
        curve[on] = 0.5 * np.sin(2 * np.pi * pitch * t[on])
    channels = {"mono": 1, "stereo": 2}[layout]
    samples = np.repeat((curve * 32767).astype(np.int16)[:, None], channels, axis=1)
    if right != 1.0:
        samples[:, 1] = samples[:, 1] * right
    with av.open(str(path), "w", format=fmt) as out:
        sound = out.add_stream(codec, rate=rate, options=options or {})
        sound.layout = layout
        packets = []
        for i in range(0, len(samples), rate):
            frame = av.AudioFrame.from_ndarray(samples[i:i + rate].reshape(1, -1), format="s16", layout=layout)
            frame.sample_rate, frame.pts, frame.time_base = rate, i, Fraction(1, rate)
            packets += sound.encode(frame)
        packets += sound.encode(None)
        kept = []
        for p in packets:
            at = float(p.pts * p.time_base)
            if left_out[0] <= at < left_out[1]:
                continue
            move = late + (jump[1] if jump and at >= jump[0] else 0.0)
            if move:
                p.pts += round(move / p.time_base)
                p.dts += round(move / p.time_base)
            kept.append(p)
        if picture:
            film = out.add_stream(picture, rate=5)
            film.width, film.height, film.pix_fmt = 64, 64, "yuv420p"
            for i in range(int((seconds + late) * 5)):
                frame = av.VideoFrame(64, 64, "yuv420p")
                for plane in frame.planes:
                    plane.update(bytes([i * 7 % 256]) * plane.buffer_size)
                frame.pts, frame.time_base = i, Fraction(1, 5)
                kept += film.encode(frame)
            kept += film.encode(None)
            kept.sort(key=lambda p: p.dts * p.time_base)
        for p in kept:
            out.mux(p)
    return path


def damage(path: Path, first: float, last: float, fill: str, keep: int = 0) -> None:
    """Overwrites the bytes of the coded sound packets that begin between these seconds, after the first `keep` of each."""
    with av.open(str(path)) as c:
        places = [(p.pos, p.size) for p in c.demux(audio=0) if p.size and first <= float(p.pts * p.time_base) < last]
    assert places
    data = bytearray(path.read_bytes())
    chance = random.Random(7)
    for pos, size in places:
        pos, size = pos + keep, size - keep
        data[pos:pos + size] = {"zeros": bytes(size), "ones": b"\xff" * size, "random": bytes(chance.randrange(256) for _ in range(size))}[fill]
    path.write_bytes(data)


# ---------- what the transcription hears ----------


class Ear:
    """Stands in for the speech model: keeps the sound it is given and writes no line."""

    audio = None

    def transcribe(self, audio, **_kw):
        self.audio = audio
        return iter(()), SimpleNamespace(language="en")


def job_for(path: Path) -> Job:
    return Job(id="j-1", type="audio.transcribe", input=str(path), output=str(path.parent / "out"), params={"model": "tiny"})


@pytest.fixture
def hear(monkeypatch):
    """The sound a transcription of the file hands to the speech model."""
    monkeypatch.setattr(transcribe, "speech_regions", lambda _audio: [])

    def run(path: Path) -> np.ndarray:
        ear = Ear()
        monkeypatch.setattr(transcribe, "_load_model", lambda *_a: ear)
        job = job_for(path)
        meta = transcribe.run(job, JobContext(job))["meta"]
        assert meta["durationSec"] == round(len(ear.audio) / RATE, 3)
        return ear.audio

    return run


def tones_in(audio: np.ndarray) -> list[tuple[float, int]]:
    """(second it begins, pitch) of the tones in the sound, to a tenth of a second and to 100 Hz."""
    step = RATE // 100
    loud = np.abs(audio[: len(audio) // step * step]).reshape(-1, step).max(axis=1) > 0.1
    out, i = [], 0
    while i < len(loud):
        if not loud[i]:
            i += 1
            continue
        end = i
        while end < len(loud) and loud[end:end + 5].any():
            end += 1
        if end - i >= 20:  # a tone, not the crack that a damaged place can leave
            part = audio[i * step:end * step]
            pitch = np.argmax(np.abs(np.fft.rfft(part * np.hanning(len(part))))) * RATE / len(part)
            out.append((round(i / 100, 1), int(round(pitch, -2))))
        i = end
    return out


# ---------- a healthy file: the samples of the speech library's own reading, exactly ----------

FORMS = {
    "wav, 8 kHz": ("a.wav", dict(codec="pcm_s16le", rate=8000)),
    "wav, 16 kHz, one channel": ("a.wav", dict(codec="pcm_s16le", rate=16000)),
    "wav, 44.1 kHz stereo": ("a.wav", dict(codec="pcm_s16le", rate=44100, layout="stereo")),
    "wav, 48 kHz stereo, 24 bit": ("a.wav", dict(codec="pcm_s24le", rate=48000, layout="stereo")),
    "wav, telephone": ("a.wav", dict(codec="pcm_mulaw", rate=8000)),
    "aiff": ("a.aiff", dict(codec="pcm_s16be", rate=44100, layout="stereo")),
    "mp3, 44.1 kHz stereo": ("a.mp3", dict(codec="libmp3lame", rate=44100, layout="stereo")),
    "mp3, 16 kHz": ("a.mp3", dict(codec="libmp3lame", rate=16000)),
    "m4a, 44.1 kHz stereo": ("a.m4a", dict(codec="aac", rate=44100, layout="stereo", fmt="mp4")),
    "m4a, 48 kHz": ("a.m4a", dict(codec="aac", rate=48000, fmt="mp4")),
    "m4a, lossless": ("a.m4a", dict(codec="alac", rate=44100, layout="stereo", fmt="mp4")),
    "aac": ("a.aac", dict(codec="aac", rate=44100, fmt="adts")),
    "opus": ("a.opus", dict(codec="libopus", rate=48000, layout="stereo", fmt="ogg")),
    "ogg": ("a.ogg", dict(codec="vorbis", rate=44100, layout="stereo", options={"strict": "-2"})),
    "ogg with a picture": ("a.ogv", dict(codec="vorbis", rate=44100, layout="stereo", fmt="ogg", options={"strict": "-2"}, picture="libvpx")),
    "flac, 44.1 kHz stereo": ("a.flac", dict(codec="flac", rate=44100, layout="stereo")),
    "flac, 8 kHz": ("a.flac", dict(codec="flac", rate=8000)),
    "amr": ("a.amr", dict(codec="libopencore_amrnb", rate=8000)),
    "3gp": ("a.3gp", dict(codec="libopencore_amrnb", rate=8000)),
    "mp4 with a picture": ("a.mp4", dict(codec="aac", rate=48000, layout="stereo", picture="mpeg4")),
    "webm with a picture": ("a.webm", dict(codec="libopus", rate=48000, layout="stereo", picture="libvpx")),
    "mkv with a picture": ("a.mkv", dict(codec="ac3", rate=48000, layout="stereo", picture="mpeg4")),
    "mpeg-ts with a picture": ("a.ts", dict(codec="aac", rate=48000, fmt="mpegts", picture="mpeg4")),
    "avi with a picture": ("a.avi", dict(codec="libmp3lame", rate=44100, layout="stereo", picture="mpeg4")),
}


@pytest.mark.parametrize("form", FORMS)
def test_a_healthy_file_gives_the_same_samples_as_the_speech_library(tmp_path, hear, form):
    from faster_whisper import decode_audio

    name, how = FORMS[form]
    path = make(tmp_path / name, **how)  # 12 s: longer than the 500,000 samples that the library puts through at once
    audio = hear(path)
    theirs = decode_audio(str(path), sampling_rate=RATE)
    assert audio.dtype == theirs.dtype == np.float32
    assert np.array_equal(audio, theirs)
    assert tones_in(audio) == tones(12)


# ---------- a damaged place ----------


@pytest.mark.parametrize("name,how,fill", [
    ("zeros.m4a", dict(codec="aac", rate=44100, fmt="mp4"), "zeros"),
    ("ones.m4a", dict(codec="aac", rate=44100, fmt="mp4"), "ones"),
    ("random.m4a", dict(codec="alac", rate=44100, fmt="mp4"), "random"),
    ("film.mp4", dict(codec="aac", rate=48000, layout="stereo", picture="mpeg4"), "zeros"),
    ("ones.3gp", dict(codec="libopencore_amrnb", rate=8000), "ones"),
    ("page.opus", dict(codec="libopus", rate=48000, fmt="ogg"), "random"),
])
def test_a_damaged_second_is_passed_over_and_the_rest_keeps_its_times(tmp_path, hear, name, how, fill):
    path = make(tmp_path / name, seconds=20, **how)
    damage(path, 8.6, 9.6, fill)
    audio = hear(path)
    assert abs(len(audio) / RATE - 20) < 0.1
    assert tones_in(audio) == [t for t in tones(20) if t[0] != 9.0]


def test_a_place_that_the_library_cannot_read_does_not_end_the_reading(tmp_path, hear):
    """70 kB of zeros, more than the media library looks through for the next page of an Ogg file: it gives an error."""
    path = make(tmp_path / "talk.opus", "libopus", 48000, fmt="ogg", seconds=40, options={"b": "200000"})
    data = bytearray(path.read_bytes())
    begin = len(data) // 3
    data[begin:begin + 70_000] = bytes(70_000)
    path.write_bytes(data)
    audio = hear(path)
    assert abs(len(audio) / RATE - 40) < 0.1
    assert tones_in(audio) == [t for t in tones(40) if not 12 < t[0] < 22]


def test_damage_that_looks_like_a_new_stream_does_not_lose_the_recording(tmp_path, hear):
    """One damaged byte makes a piece of sound in an FLV file a piece of a picture that the file did not announce. PyAV
    does not know that stream and raises IndexError when it reaches the end of the file."""
    path = make(tmp_path / "talk.flv", "aac", 44100, seconds=20)
    data = bytearray(path.read_bytes())
    at, places = 13, []
    while at < len(data):
        if data[at] == 8:  # a tag with sound
            places.append(at)
        at += 11 + int.from_bytes(data[at + 1:at + 4], "big") + 4
    data[places[len(places) // 2]] = 9
    path.write_bytes(data)
    audio = hear(path)
    assert abs(len(audio) / RATE - 20) < 0.1
    assert tones_in(audio) == tones(20)


def test_a_frame_that_cannot_be_converted_is_passed_over(tmp_path, hear, monkeypatch):
    """A damaged packet can decode to sound of an impossible form, which no converter takes."""
    real = av.AudioResampler
    seen: list = []

    class Refuses:
        def __init__(self, **how):
            self.real = real(**how)

        def resample(self, frame):
            if frame is not None and all(frame is not f for f in seen):
                seen.append(frame)
            if len(seen) > 100 and frame is seen[100]:
                raise av.error.ArgumentError(22, "Invalid argument")
            return self.real.resample(frame)

    monkeypatch.setattr(av, "AudioResampler", Refuses)
    audio = hear(make(tmp_path / "talk.mkv", "aac", 48000, seconds=20))
    assert len(seen) > 800
    assert abs(len(audio) / RATE - 20) < 0.1
    assert tones_in(audio) == tones(20)


def test_one_damaged_packet_of_an_mp3_does_not_end_the_reading(tmp_path, hear):
    # An MP3 has no time stamps of its own (they are counted from the packets), so the one or two packets are missing.
    path = make(tmp_path / "talk.mp3", "libmp3lame", 44100, layout="stereo", seconds=20)
    damage(path, 8.6, 8.63, "ones")
    audio = hear(path)
    assert abs(len(audio) / RATE - 20) < 0.15
    assert [(round(s, 0), pitch) for s, pitch in tones_in(audio)] == tones(20)


@pytest.mark.parametrize("name,how,keep", [
    ("talk.mp3", dict(codec="libmp3lame", rate=44100, layout="stereo"), 4),
    ("talk.aac", dict(codec="aac", rate=44100, fmt="adts"), 7),
])
def test_a_damaged_second_in_a_form_without_time_stamps_keeps_its_length_where_its_packets_are_found(tmp_path, hear, name, how, keep):
    """The heads of the packets are whole, so the library still finds each one."""
    path = make(tmp_path / name, seconds=20, **how)
    damage(path, 8.6, 9.6, "ones", keep)
    found = tones_in(hear(path))
    assert [(round(s), pitch) for s, pitch in found] == [t for t in tones(20) if t[0] != 9.0]
    assert all(abs(s - round(s)) <= 0.2 for s, _ in found)


@pytest.mark.parametrize("holes", [[(1, 70_000), (2, 70_000), (3, 70_000), (4, 70_000)], [(1, 300_000)]], ids=["four", "a long one"])
def test_errors_at_different_places_do_not_add_up_to_the_limit_of_one_place(tmp_path, hear, monkeypatch, holes):
    path = make(tmp_path / "talk.opus", "libopus", 48000, fmt="ogg", seconds=60, options={"b": "200000"})
    data = bytearray(path.read_bytes())
    for fifth, size in holes:
        data[fifth * len(data) // 5:fifth * len(data) // 5 + size] = bytes(size)
    assert any(data[-50_000:])
    path.write_bytes(data)
    monkeypatch.setattr(sound, "MAX_READ_ERRORS", 3)
    assert tones_in(hear(path))[-1] == tones(60)[-1]


# ---------- time that is missing: silence stands in its place ----------


def test_sound_that_begins_later_than_the_picture_keeps_its_times(tmp_path, hear):
    path = make(tmp_path / "late.mp4", "aac", 48000, picture="mpeg4", late=4.0)
    audio = hear(path)
    assert tones_in(audio) == [(s + 4, pitch) for s, pitch in tones(12)]
    assert not audio[: int(3.9 * RATE)].any()


@pytest.mark.parametrize("name,how", [
    ("gap.mp4", dict(codec="aac", rate=48000, picture="mpeg4")),
    ("gap.mkv", dict(codec="aac", rate=48000)),
    ("gap.webm", dict(codec="libopus", rate=48000)),
])
def test_a_gap_in_the_sound_keeps_the_times_after_it(tmp_path, hear, name, how):
    path = make(tmp_path / name, seconds=20, left_out=(6.6, 12.6), **how)
    audio = hear(path)
    assert abs(len(audio) / RATE - 20) < 0.1
    assert tones_in(audio) == [t for t in tones(20) if not 6.6 <= t[0] < 12.6]
    assert not audio[int(6.8 * RATE): int(12.4 * RATE)].any()


def test_many_small_gaps_do_not_add_up(tmp_path, hear):
    """Recordings of calls leave out the packets of quiet moments: here one tenth of every second from the fifth on."""
    path = make(tmp_path / "call.mkv", "pcm_s16le", 16000, seconds=20)
    with av.open(str(path)) as c, av.open(str(tmp_path / "gaps.mkv"), "w") as out:
        stream = out.add_stream_from_template(c.streams.audio[0])
        for p in c.demux(audio=0):
            if p.size and not (float(p.pts * p.time_base) > 5 and float(p.pts * p.time_base) % 1 >= 0.85):
                p.stream = stream
                out.mux(p)
    audio = hear(tmp_path / "gaps.mkv")
    assert len(tones_in(audio)) == len(tones(20))
    for (found, _), (begins, _) in zip(tones_in(audio), tones(20)):
        assert abs(found - begins) <= 0.3


def test_a_gap_of_less_than_half_a_second_keeps_the_times_after_it(tmp_path, hear):
    audio = hear(make(tmp_path / "gap.mkv", "libopus", 48000, seconds=20, left_out=(5.8, 6.2)))
    assert tones_in(audio) == tones(20)


# ---------- files joined end to end ----------


@pytest.mark.parametrize("name,first,second", [
    ("same.mp3", dict(codec="libmp3lame", rate=44100, layout="stereo"), dict(codec="libmp3lame", rate=44100, layout="stereo")),
    ("different.mp3", dict(codec="libmp3lame", rate=22050), dict(codec="libmp3lame", rate=44100, layout="stereo")),
    ("mono-then-stereo.aac", dict(codec="aac", rate=44100, fmt="adts"), dict(codec="aac", rate=44100, layout="stereo", fmt="adts")),
    ("chain.opus", dict(codec="libopus", rate=48000, fmt="ogg"), dict(codec="libopus", rate=48000, fmt="ogg")),  # its clock starts again
    ("mono-then-stereo.opus", dict(codec="libopus", rate=48000, fmt="ogg"), dict(codec="libopus", rate=48000, layout="stereo", fmt="ogg")),
    ("stereo-then-mono.opus", dict(codec="libopus", rate=48000, layout="stereo", fmt="ogg"), dict(codec="libopus", rate=48000, fmt="ogg")),
    ("44-then-48.ogg", dict(codec="vorbis", rate=44100, layout="stereo", options={"strict": "-2"}),
     dict(codec="vorbis", rate=48000, layout="stereo", options={"strict": "-2"})),
    ("opus-then-vorbis.ogg", dict(codec="libopus", rate=48000, fmt="ogg"), dict(codec="vorbis", rate=44100, layout="stereo", options={"strict": "-2"})),
    ("vorbis-then-opus.ogg", dict(codec="vorbis", rate=44100, layout="stereo", options={"strict": "-2"}), dict(codec="libopus", rate=48000, fmt="ogg")),
    ("flac-then-opus.ogg", dict(codec="flac", rate=48000, fmt="ogg"), dict(codec="libopus", rate=48000, fmt="ogg")),
    ("opus-then-flac.ogg", dict(codec="libopus", rate=48000, fmt="ogg"), dict(codec="flac", rate=48000, fmt="ogg")),
    ("44-then-48.aac", dict(codec="aac", rate=44100, fmt="adts"), dict(codec="aac", rate=48000, fmt="adts")),
])
def test_joined_files_are_read_to_the_end(tmp_path, hear, name, first, second):
    a = make(tmp_path / f"1-{name}", seconds=10, **first)
    b = make(tmp_path / f"2-{name}", seconds=12, **second)
    joined = tmp_path / name
    joined.write_bytes(a.read_bytes() + b.read_bytes())
    found = tones_in(hear(joined))
    assert [(round(s), pitch) for s, pitch in found] == tones(10) + [(s + 10, pitch) for s, pitch in tones(12)]
    assert all(abs(s - round(s)) <= 0.2 for s, _ in found)


def test_joined_ogg_files_of_different_forms_give_the_samples_of_each(tmp_path, hear):
    mono = make(tmp_path / "mono.opus", "libopus", 48000, fmt="ogg", seconds=10)
    stereo = make(tmp_path / "stereo.opus", "libopus", 48000, fmt="ogg", seconds=12, layout="stereo")
    joined = tmp_path / "joined.opus"
    joined.write_bytes(mono.read_bytes() + stereo.read_bytes() + mono.read_bytes())
    assert np.array_equal(hear(joined), np.concatenate([hear(mono), hear(stereo), hear(mono)]))


def test_a_joined_ogg_file_between_two_of_another_codec_is_read_too(tmp_path, hear):
    """The library can go on with the third file, and passes over the second without a word."""
    opus = make(tmp_path / "1.ogg", "libopus", 48000, fmt="ogg", seconds=10)
    vorbis = make(tmp_path / "2.ogg", "vorbis", 44100, layout="stereo", options={"strict": "-2"}, seconds=12)
    joined = tmp_path / "joined.ogg"
    joined.write_bytes(opus.read_bytes() + vorbis.read_bytes() + opus.read_bytes())
    assert np.array_equal(hear(joined), np.concatenate([hear(opus), hear(vorbis), hear(opus)]))


@pytest.mark.parametrize("layout", ["mono", "stereo"])
@pytest.mark.parametrize("left_out", [(2.6, 4.6), (4.6, 8.6)], ids=["early", "in the last seconds"])
def test_a_gap_in_the_first_of_joined_ogg_files_keeps_the_times_after_it(tmp_path, hear, layout, left_out):
    first = make(tmp_path / "1.opus", "libopus", 48000, fmt="ogg", seconds=12, left_out=left_out)
    second = make(tmp_path / "2.opus", "libopus", 48000, fmt="ogg", seconds=10, layout=layout)
    joined = tmp_path / "joined.opus"
    joined.write_bytes(first.read_bytes() + second.read_bytes())
    assert tones_in(hear(joined)) == [t for t in tones(12) if not left_out[0] <= t[0] < left_out[1]] + [(s + 12, pitch) for s, pitch in tones(10)]


def test_a_joined_ogg_file_that_cannot_be_opened_does_not_end_the_reading(tmp_path, hear):
    mono = make(tmp_path / "1.opus", "libopus", 48000, fmt="ogg", seconds=10)
    stereo = make(tmp_path / "2.opus", "libopus", 48000, fmt="ogg", seconds=12, layout="stereo")
    joined = tmp_path / "joined.opus"
    joined.write_bytes(mono.read_bytes() + stereo.read_bytes().replace(b"OpusHead", b"\xff" * 8) + stereo.read_bytes())
    assert tones_in(hear(joined)) == tones(10) + [(s + 10, pitch) for s, pitch in tones(12)]


def test_a_joined_film_without_sound_does_not_end_the_reading(tmp_path, hear):
    mono = make(tmp_path / "1.opus", "libopus", 48000, fmt="ogg", seconds=10)
    stereo = make(tmp_path / "2.opus", "libopus", 48000, fmt="ogg", seconds=12, layout="stereo")
    with av.open(str(tmp_path / "film.ogv"), "w", format="ogg") as out:
        film = out.add_stream("libvpx", rate=5)
        film.width, film.height, film.pix_fmt = 64, 64, "yuv420p"
        for i in range(25):
            frame = av.VideoFrame(64, 64, "yuv420p")
            for plane in frame.planes:
                plane.update(bytes([i * 7 % 256]) * plane.buffer_size)
            frame.pts, frame.time_base = i, Fraction(1, 5)
            out.mux(film.encode(frame))
        out.mux(film.encode(None))
    joined = tmp_path / "joined.ogg"
    joined.write_bytes(mono.read_bytes() + (tmp_path / "film.ogv").read_bytes() + stereo.read_bytes())
    assert tones_in(hear(joined)) == tones(10) + [(s + 10, pitch) for s, pitch in tones(12)]


def test_a_joined_ogg_file_is_found_when_the_first_one_gave_no_sound(tmp_path, hear):
    lost = make(tmp_path / "1.ogg", "flac", 48000, fmt="ogg", seconds=10).read_bytes()
    second = lost.index(b"OggS", 4)  # only the first page is left, which says what the file is
    vorbis = make(tmp_path / "2.ogg", "vorbis", 44100, layout="stereo", options={"strict": "-2"}, seconds=12)
    joined = tmp_path / "joined.ogg"
    joined.write_bytes(lost[:second] + bytes(len(lost) - second) + vorbis.read_bytes())
    assert tones_in(hear(joined)) == tones(12)


def test_chance_bytes_that_look_like_a_tag_take_no_sound_away(tmp_path, hear):
    path = make(tmp_path / "talk.mp3", "libmp3lame", 44100, seconds=20)
    data = bytearray(path.read_bytes())
    at = len(data) // 2
    data[at:at + 10] = b"ID3\3\0\0\0\2\0\0"  # "a tag of 32,768 bytes": two seconds of sound
    path.write_bytes(data)
    found = tones_in(hear(path))
    assert [pitch for _, pitch in found] == [pitch for _, pitch in tones(20)]
    assert all(abs(s - t) <= 0.2 for (s, _), (t, _) in zip(found, tones(20)))


@pytest.mark.parametrize("name,how", [
    ("talk.mp3", dict(codec="libmp3lame", rate=44100, layout="stereo")),
    ("talk.aac", dict(codec="aac", rate=44100, fmt="adts")),
])
def test_a_cover_picture_between_joined_files_is_no_sound_and_no_missing_time(tmp_path, hear, name, how):
    """The bytes of a picture hold beginnings that look like those of sound. The picture stands in an ID3 tag, as music
    programs write it; here it is made of chance bytes, as a PNG picture nearly is."""
    whole = make(tmp_path / f"1-{name}", seconds=10, **how).read_bytes()
    own = 10 + int.from_bytes(whole[6:10], "big") if whole[:3] == b"ID3" else 0  # a tag of a few bytes, from the library
    picture = b"\0image/png\0\3\0" + random.Random(3).randbytes(1_500_000)
    frame = b"APIC" + len(picture).to_bytes(4, "big") + b"\0\0" + picture
    tag = b"ID3\3\0\0" + bytes(len(frame) >> bits & 127 for bits in (21, 14, 7, 0)) + frame
    joined = tmp_path / name
    joined.write_bytes((tag + whole[own:]) * 3)
    found = tones_in(hear(joined))
    assert [(round(s), pitch) for s, pitch in found] == [(s + 10 * k, pitch) for k in range(3) for s, pitch in tones(10)]
    assert all(abs(s - round(s)) <= 0.2 for s, _ in found)


# ---------- wrong time stamps ----------


def patched(path: Path, mark: bytes, skip: int, value: bytes) -> Path:
    """Overwrites the bytes that begin `skip` bytes after the first `mark` in the file."""
    data = bytearray(path.read_bytes())
    at = data.index(mark) + len(mark) + skip
    data[at:at + len(value)] = value
    path.write_bytes(data)
    return path


def test_a_jump_beyond_the_length_the_file_states_is_not_believed(tmp_path, hear):
    path = make(tmp_path / "jump.mkv", "aac", 48000, seconds=20, jump=(10.0, 1000.0))
    # What the file says of its length (Matroska's Duration, in thousandths of a second) is put back to 20 s.
    patched(path, b"\x44\x89\x88", 0, np.array(20000.0, dtype=">f8").tobytes())
    audio = hear(path)
    assert abs(len(audio) / RATE - 20) < 0.1
    assert tones_in(audio) == tones(20)


def test_a_jump_of_many_hours_is_not_believed_even_when_the_file_states_them(tmp_path, hear):
    path = make(tmp_path / "jump.mkv", "aac", 48000, seconds=20, jump=(10.0, 9 * 3600.0))
    audio = hear(path)
    assert abs(len(audio) / RATE - 20) < 0.1
    assert tones_in(audio) == tones(20)


def test_a_jump_that_leaves_no_room_for_the_sound_after_it_is_not_believed(tmp_path, hear):
    path = make(tmp_path / "jump.mkv", "aac", 48000, seconds=20, jump=(10.0, 9.0))
    patched(path, b"\x44\x89\x88", 0, np.array(20000.0, dtype=">f8").tobytes())
    audio = hear(path)
    assert abs(len(audio) / RATE - 20) < 0.1
    assert tones_in(audio) == tones(20)


@pytest.mark.parametrize("changes,silence", [
    ([(10, -3.0), (11, 5.0)], [(11, 5)]),  # seen in a Matroska file with a tenth of its bytes gone
    ([(10, 20.0), (11, 5.0)], [(11, 5)]),
    ([(10, 20.0), (11, 30.0), (12, 5.0)], [(12, 5)]),
    ([(10, 5.0), (30, -30.0)], [(10, 5)]),  # a gap, and later a joined file
    ([(10, -10.0), (30, -5.0)], [(30, 5)]),  # a joined file, and later a gap in it
    ([(5, 4.0), (8, -8.0)], [(5, 4)]),  # a gap in the last seconds before a joined file
])
def test_a_short_run_of_wrong_stamps_beside_a_gap_moves_nothing_after_it(changes, silence):
    found = sound._silences([(at * RATE, ahead) for at, ahead in changes], 60.0, 50 * RATE)
    assert found == [(at * RATE, n * RATE) for at, n in silence]


def test_a_long_stretch_of_wrong_stamps_moves_nothing_when_the_clock_is_right_again():
    chance = random.Random(5)
    wrong = [((10 + k) * RATE, chance.uniform(1, 20)) for k in range(200)]
    assert sound._silences([*wrong, (210 * RATE, 0.0)], None, 300 * RATE) == []
    # The same around a gap: it is kept, and nothing else is put in.
    wrong = [(at, x + 5) for at, x in wrong]
    assert sound._silences([(5 * RATE, 5.0), *wrong, (210 * RATE, 5.0)], None, 300 * RATE) == [(5 * RATE, 5 * RATE)]


def test_a_gap_in_joined_files_that_state_the_length_of_the_first_is_kept():
    assert sound._silences([(5 * RATE, 4.0), (11 * RATE, -11.0)], 15.0, 30 * RATE) == [(5 * RATE, 4 * RATE)]


@pytest.mark.parametrize("wrong", [60_000, 1_000], ids=["ahead", "back"])
def test_a_stretch_with_wrong_stamps_leaves_the_rest_at_its_times(tmp_path, hear, wrong):
    """One cluster of a Matroska file (5 s of sound) says a wrong time; the next one is right again."""
    path = make(tmp_path / "cluster.mkv", "aac", 48000, seconds=40)
    data = bytearray(path.read_bytes())
    at = 0
    for _ in range(3):  # the third cluster: its time is a number of two bytes, in thousandths of a second
        at = data.index(b"\x1f\x43\xb6\x75", at + 1)
    place = data.index(b"\xe7\x82", at) + 2
    assert 9_000 < int.from_bytes(data[place:place + 2], "big") < 11_000
    data[place:place + 2] = wrong.to_bytes(2, "big")
    patched_length = data.index(b"\x44\x89\x88") + 3  # the file states no wrong length either: two minutes
    data[patched_length:patched_length + 8] = np.array(120_000.0, dtype=">f8").tobytes()
    path.write_bytes(data)
    audio = hear(path)
    assert abs(len(audio) / RATE - 40) < 0.5
    assert tones_in(audio) == tones(40)


# ---------- nothing to read ----------


@pytest.mark.parametrize("what", ["text", "empty", "only damaged packets", "a picture without sound"])
def test_a_file_without_any_readable_sound_is_refused(tmp_path, hear, what):
    path = tmp_path / "talk.m4a"
    if what == "text":
        path.write_text("these are words, not sound\n" * 200)
    elif what == "empty":
        path.write_bytes(b"")
    elif what == "only damaged packets":
        make(path, "aac", 44100, fmt="mp4", seconds=4)
        damage(path, -1, 5, "zeros")
    else:
        with av.open(str(path), "w", format="mp4") as out:
            film = out.add_stream("mpeg4", rate=5)
            film.width, film.height, film.pix_fmt = 64, 64, "yuv420p"
            for i in range(10):
                out.mux(film.encode(av.VideoFrame(64, 64, "yuv420p")))
            out.mux(film.encode(None))
    with pytest.raises(JobError) as e:
        hear(path)
    assert e.value.code == "UNSUPPORTED_INPUT" and e.value.message == "the input has no decodable audio"


# ---------- FR-877: a play list in a recording's clothes asks nothing of the network and reads no other file ----------


@pytest.fixture
def listener():
    server = socket.create_server(("127.0.0.1", 0))
    asked: list = []

    def accept():
        while True:
            try:
                conn, peer = server.accept()
            except OSError:
                return
            asked.append(peer)
            conn.close()

    threading.Thread(target=accept, daemon=True).start()
    yield SimpleNamespace(port=server.getsockname()[1], asked=asked)
    server.close()


HLS = "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:10\n#EXT-X-MEDIA-SEQUENCE:0\n#EXTINF:6.0,\n{0}\n#EXT-X-ENDLIST\n"
MASTER = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=100000\n{0}\n"
CONCAT = "ffconcat version 1.0\nfile '{0}'\n"
DASH = ('<?xml version="1.0"?>\n<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT6S"><Period>'
        '<AdaptationSet mimeType="audio/mp4"><Representation id="1" bandwidth="1000"><BaseURL>{0}</BaseURL></Representation>'
        "</AdaptationSet></Period></MPD>")
SDP = "v=0\no=- 0 0 IN IP4 127.0.0.1\ns=talk\nc=IN IP4 127.0.0.1\nt=0 0\nm=audio {0} RTP/AVP 0\n"


@pytest.mark.parametrize("ending", [".mp3", ".wav", ".m3u8"])
@pytest.mark.parametrize("list_", ["hls", "master", "concat", "dash", "sdp"])
def test_a_disguised_play_list_reads_no_other_file_and_makes_no_request(tmp_path, hear, listener, list_, ending):
    make(tmp_path / "near.ts", "aac", 48000, seconds=4, fmt="mpegts")
    make(tmp_path / "near.wav", "pcm_s16le", 16000, seconds=4)
    (tmp_path / "near.m3u8").write_text(HLS.format("near.ts"))
    web = f"http://127.0.0.1:{listener.port}/a"
    lists = {
        "hls": [HLS.format(to) for to in ("near.ts", str(tmp_path / "near.ts"), f"file://{tmp_path / 'near.ts'}", web + ".ts", f"tcp://127.0.0.1:{listener.port}")],
        "master": [MASTER.format(to) for to in ("near.m3u8", web + ".m3u8")],
        "concat": [CONCAT.format(to) for to in ("near.wav", str(tmp_path / "near.wav"), web + ".wav")],
        "dash": [DASH.format(to) for to in ("near.wav", web + ".mp4")],
        "sdp": [SDP.format(listener.port)],
    }[list_]
    for i, text in enumerate(lists):
        path = tmp_path / f"talk{i}{ending}"
        path.write_text(text)
        with pytest.raises(JobError) as e:
            hear(path)
        assert e.value.code == "UNSUPPORTED_INPUT", text
    assert listener.asked == []


# ---------- bounds ----------


def test_a_cancel_is_noticed_during_the_reading(tmp_path):
    path = make(tmp_path / "talk.m4a", "aac", 44100, fmt="mp4", seconds=60)
    calls = []

    def check():
        calls.append(1)
        if len(calls) == 20:
            raise JobCancelled()

    with pytest.raises(JobCancelled):
        sound.read_sound(str(path), check)
    assert len(calls) == 20


def test_a_cancel_during_the_reading_ends_the_job_as_cancelled(tmp_path, monkeypatch):
    job = job_for(make(tmp_path / "talk.wav", "pcm_s16le", 16000))

    def cancelled(_path, _check):
        raise JobCancelled()

    monkeypatch.setattr(sound, "read_sound", cancelled)
    with pytest.raises(JobCancelled):
        transcribe.run(job, JobContext(job))


def test_a_file_that_is_nothing_but_damage_for_too_long_is_given_up_with_what_was_read(tmp_path, monkeypatch):
    path = make(tmp_path / "talk.m4a", "aac", 44100, fmt="mp4", seconds=20)
    damage(path, 5, 15, "zeros")
    monkeypatch.setattr(sound, "MAX_DAMAGE_SEC", -1)
    assert 4.5 < len(sound.read_sound(str(path), lambda: None)) / RATE < 5.5


def test_many_wrong_jumps_never_add_up_to_more_than_the_limit(monkeypatch):
    monkeypatch.setattr(sound, "MAX_SILENCE_SEC", 100)
    changes = [(k * RATE, 60.0 * k) for k in range(1, 200)]
    assert sum(n for _, n in sound._silences(changes, None, 200 * RATE)) <= 100 * RATE


def test_a_file_whose_every_time_stamp_is_wrong_takes_no_more_than_seconds_and_can_be_cancelled():
    changes = [(k * 320, -0.3 * k) for k in range(200_000)]  # over an hour of sound
    begun = time.process_time()
    assert sound._silences(changes, None, 200_000 * 320) == []
    assert time.process_time() - begun < 20  # about 2 s; it took over a minute when every change looked at all the others
    calls = []

    def check():
        calls.append(1)
        if len(calls) == 20:
            raise JobCancelled()

    with pytest.raises(JobCancelled):
        sound._silences(changes, None, 200_000 * 320, check)


# ---------- the length that the file states ----------


@pytest.mark.parametrize("cut", [False, True], ids=["whole", "cut short"])
def test_a_recording_that_was_cut_short_is_logged_with_both_lengths_and_no_name(tmp_path, hear, caplog, cut):
    caplog.set_level(logging.INFO, logger="ao_worker")
    path = make(tmp_path / "interview-with-anna.flac", "flac", 16000, seconds=40)
    if cut:
        path.write_bytes(path.read_bytes()[: path.stat().st_size // 4])
    read = len(hear(path)) / RATE
    said = [r.getMessage() for r in caplog.records if "than the file states" in r.getMessage()]
    assert said == ([f"less sound was read than the file states: {read:.1f} s of 40.0 s"] if cut else [])
    assert "interview-with-anna" not in caplog.text


# ---------- channels that cancel each other ----------


@pytest.mark.parametrize("name,how", [
    ("balanced.wav", dict(codec="pcm_s16le", rate=48000, right=-1.0)),
    ("balanced.m4a", dict(codec="aac", rate=44100, fmt="mp4", right=-1.0)),
    ("nearly.flac", dict(codec="flac", rate=44100, right=-0.98)),
])
def test_channels_with_opposite_sign_are_not_read_as_silence(tmp_path, hear, name, how):
    """The same voice with opposite sign on both channels (a balanced microphone on a stereo input) is silence when mixed."""
    audio = hear(make(tmp_path / name, layout="stereo", **how))
    assert tones_in(audio) == tones(12)
    assert abs(np.abs(audio).max() - 0.5) < 0.05  # the louder channel, as loud as it is


@pytest.mark.parametrize("right", [-0.98, -1.02])
def test_the_louder_channel_is_taken(tmp_path, hear, right):
    audio = hear(make(tmp_path / "both.wav", "pcm_s16le", 16000, layout="stereo", right=right))
    assert abs(np.abs(audio).max() - 0.5 * max(1.0, -right)) < 0.002


def test_only_a_silent_mix_is_read_a_second_time(tmp_path, monkeypatch):
    opened = []
    real = av.open
    ordinary = make(tmp_path / "ordinary.wav", "pcm_s16le", 48000, layout="stereo", right=0.5)
    one = make(tmp_path / "one.wav", "pcm_s16le", 16000)
    balanced = make(tmp_path / "balanced.wav", "pcm_s16le", 48000, layout="stereo", right=-1.0)
    monkeypatch.setattr(av, "open", lambda *a, **k: opened.append(1) or real(*a, **k))
    for path, times in ((ordinary, 1), (one, 1), (balanced, 2)):
        opened.clear()
        sound.read_sound(str(path), lambda: None)
        assert len(opened) == times, path.name


def test_a_silent_stereo_recording_stays_silent(tmp_path, hear):
    path = tmp_path / "quiet.wav"
    with wave.open(str(path), "wb") as wav:
        wav.setparams((2, 2, 16000, 0, "NONE", "not compressed"))
        wav.writeframes(bytes(4 * 16000 * 5))
    audio = hear(path)
    assert len(audio) == 5 * RATE and not audio.any()
