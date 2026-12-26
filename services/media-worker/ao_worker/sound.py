"""The sound of a recording as the speech model takes it: one channel, 16,000 samples a second, 16 bit (FR-1051).

faster-whisper's own `decode_audio` stops without a word at the first damaged packet and at the join of two files, and
throws the time stamps away. This loop reads packet by packet to the end of the file. Damaged packets are passed over.
Where the time stamps show that time is missing (a damaged stretch, a sound that begins after its picture, a gap),
silence stands in its place, so a time in the transcript is the time in the recording. A healthy file gives exactly the
samples that `decode_audio` gives (tests/test_sound.py). Channels that cancel each other when they are mixed are read
once more, apart, and the louder one is taken.
"""
from __future__ import annotations

import io
import logging
import time
from typing import Callable

log = logging.getLogger("ao_worker.sound")

SAMPLE_RATE = 16000
# Time stamps and samples may differ by so much before time counts as missing: codecs begin a little early or late.
SLACK_SEC = 0.25
# No more silence than this is put in for one file, whatever its time stamps say (2 hours: 230 MB of samples).
MAX_SILENCE_SEC = 2 * 3600
# A stretch of wrong time stamps is known by the right ones that come after it; looked for in so many changes.
LOOK_AHEAD = 50
# The reading ends when nothing but damage has come for so long, or when the file cannot be read on after so many tries.
MAX_DAMAGE_SEC = 300
MAX_READ_ERRORS = 100
# A mix below this level (root mean square of full scale; -54 dB) is nearly silent. A channel is taken in its place when it
# is so many times louder: then the channels cancelled each other.
NEARLY_SILENT = 0.002
CANCELLED = 10


class NoSound(Exception):
    """Nothing in the file could be read as sound."""


class _File:
    """The open file, as the media library reads it. The library gets no path to open and no protocol to open one with, so
    a play list or a script in a recording's clothes reads no other file and makes no request (FR-877)."""

    def __init__(self, file, check_cancelled: Callable[[], None]):
        self.name = file.name  # the library looks at the ending of the name when it guesses the form
        self.seek, self.tell = file.seek, file.tell
        self._read, self._check = file.read, check_cancelled

    def read(self, size: int) -> bytes:
        self._check()
        return self._read(size)


def _packets(container, stream, count: dict):
    """The packets of the sound up to the end of the file; a place that cannot be read is passed over."""
    import av

    errors = 0
    while True:
        try:
            for packet in container.demux(stream):
                if packet.size:  # an empty one tells the decoder that the file has ended
                    errors = 0
                    yield packet
            return
        except av.error.FFmpegError:
            count["unreadable"] += 1
            errors += 1
            if errors >= MAX_READ_ERRORS:
                return


def _silences(changes: list[tuple[int, float]], stated: float | None) -> list[tuple[int, int]]:
    """(sample, number of samples) of the silences to put in. `changes`: from this sample on, the time stamps are so many
    seconds ahead of the samples read. A clock that goes back (joined files) is read on from where it was; so is one that
    jumps further than the file's stated length or than MAX_SILENCE_SEC, and a stretch after which the clock is right again."""
    out: list[tuple[int, int]] = []
    ahead = 0.0  # the silence put in so far
    correction = 0.0  # what the file's clock is wrong by
    for i, (at, stamp) in enumerate(changes):
        offset = stamp + correction
        jump = offset - ahead
        if abs(jump) <= SLACK_SEC:
            continue
        if any(abs(later + correction - ahead) <= SLACK_SEC for _, later in changes[i + 1:i + 1 + LOOK_AHEAD]):
            continue
        if jump < 0 or offset > MAX_SILENCE_SEC or (stated is not None and at / SAMPLE_RATE + offset > stated + 1):
            correction -= jump
            continue
        out.append((at, round(jump * SAMPLE_RATE)))
        ahead = offset
    return out


def _level(samples) -> float:
    """The root mean square of the samples, as a part of full scale."""
    import numpy as np

    size = 1 << 20
    total = sum(float(np.square(samples[i:i + size], dtype=np.float64).sum()) for i in range(0, len(samples), size))
    return (total / max(1, len(samples))) ** 0.5 / 32768


def read_sound(path: str, check_cancelled: Callable[[], None]):
    """The first sound track of the file, mixed to one channel, as an int16 array. Raises NoSound, or the media library's
    or the system's error when the file cannot be opened. `check_cancelled` is called at every piece read."""
    import av

    samples, channels = _read(path, check_cancelled)
    mixed = samples[:, 0]
    if channels < 2 or _level(mixed) >= NEARLY_SILENT:
        return mixed
    try:
        apart, _ = _read(path, check_cancelled, apart=True)
    except (av.error.FFmpegError, ValueError, NoSound):
        return mixed
    levels = [_level(apart[:, c]) for c in range(apart.shape[1])]
    loudest = max(range(len(levels)), key=levels.__getitem__)
    if levels[loudest] <= max(NEARLY_SILENT, CANCELLED * _level(mixed)):
        return mixed
    log.info("the channels cancel each other when mixed; one of the %d is taken", len(levels))
    return apart[:, loudest].copy()


def _read(path: str, check_cancelled: Callable[[], None], apart: bool = False):
    """(samples, channels of the file): the sound as an array of (sample, channel), mixed to one channel or `apart`."""
    import av
    import numpy as np

    def resampler():
        return av.AudioResampler(format="s16", layout=layout, rate=SAMPLE_RATE)

    raw = io.BytesIO()
    changes: list[tuple[int, float]] = []
    count = {"damaged": 0, "unreadable": 0}

    def put(frames) -> None:
        for f in frames:
            raw.write(f.to_ndarray().tobytes())

    with open(path, "rb") as file, av.open(_File(file, check_cancelled), mode="r", metadata_errors="ignore",
                                           container_options={"protocol_whitelist": "none"}) as container:
        if not container.streams.audio or container.streams.audio[0].codec_context is None:
            raise NoSound()
        stream = container.streams.audio[0]
        channels = stream.codec_context.channels
        layout = stream.codec_context.layout.name if apart else "mono"
        begin = None if container.start_time is None else container.start_time / av.time_base
        stated = None if container.duration is None else container.duration / av.time_base
        to_mono = resampler()
        clock = 0.0  # the end of the sound read so far, by its number of samples
        ahead = 0.0  # what the time stamps are ahead of it

        def take(frames) -> None:
            nonlocal begin, to_mono, clock, ahead
            for frame in frames:
                if frame.pts is not None:
                    stamp = float(frame.pts * stream.time_base)
                    begin = stamp if begin is None else begin
                    if abs(stamp - begin - clock - ahead) > SLACK_SEC:
                        ahead = stamp - begin - clock
                        changes.append((round(clock * SAMPLE_RATE), ahead))
                clock += frame.samples / frame.sample_rate
                frame.pts = None
                try:
                    put(to_mono.resample(frame))
                except ValueError:  # joined files: the form of the sound has changed
                    put(to_mono.resample(None))
                    to_mono = resampler()
                    put(to_mono.resample(frame))

        last_sound = time.monotonic()
        for packet in _packets(container, stream, count):
            check_cancelled()
            try:
                frames = packet.decode()
            except av.error.FFmpegError:
                count["damaged"] += 1
                if time.monotonic() - last_sound > MAX_DAMAGE_SEC:
                    break
                continue
            if frames:
                last_sound = time.monotonic()
                take(frames)
        try:
            take(stream.codec_context.decode(None))
        except av.error.FFmpegError:
            count["damaged"] += 1
        put(to_mono.resample(None))

    check_cancelled()
    samples = np.frombuffer(raw.getbuffer(), dtype=np.int16).reshape(-1, channels if apart else 1)
    if not len(samples):
        raise NoSound()
    silences = _silences(changes, stated)
    if silences:
        whole = np.zeros((len(samples) + sum(n for _, n in silences), samples.shape[1]), dtype=np.int16)
        begins = [0, *(min(at, len(samples)) for at, _ in silences), len(samples)]
        moved = 0
        for i, (a, b) in enumerate(zip(begins, begins[1:])):
            whole[a + moved:b + moved] = samples[a:b]
            moved += silences[i][1] if i < len(silences) else 0
        samples = whole
    seconds = len(samples) / SAMPLE_RATE
    if count["damaged"] or count["unreadable"] or silences:
        log.info("sound read past damage: %d damaged packets, %d unreadable places, %.1f s of silence put in",
                 count["damaged"], count["unreadable"], sum(n for _, n in silences) / SAMPLE_RATE)
    if stated is not None and stated - seconds > max(2.0, 0.02 * stated):
        log.warning("less sound was read than the file states: %.1f s of %.1f s", seconds, stated)
    return samples, channels
