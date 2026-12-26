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
import math
import re
import time
from typing import Callable

log = logging.getLogger("ao_worker.sound")

SAMPLE_RATE = 16000
# Time stamps and samples may differ by so much before time counts as missing: codecs begin a little early or late.
SLACK_SEC = 0.25
# No more silence than this is put in for one file, whatever its time stamps say (2 hours: 230 MB of samples).
MAX_SILENCE_SEC = 2 * 3600
# A change of the time stamps that is turned back within so many seconds was a wrong one, whatever the right one is; looked
# for in so many changes. (With no limit, a file whose every time stamp is wrong would take minutes.)
SOON_SEC = 5
LOOK_AHEAD = 50
# The reading ends when nothing but damage has come for so long, or after so many errors at one place of the file. (The
# library takes 32 KB at a time, and there can be an error for each small piece in them.)
MAX_DAMAGE_SEC = 300
MAX_READ_ERRORS = 3000
# Forms without time stamps of their own. The library counts the time from the pieces, at the rate of the first one, which
# is wrong after a join; here only the length of the damaged pieces is counted.
WITHOUT_STAMPS = ("aac", "ac3", "dts", "eac3", "loas", "mp3")
# The library reads ahead by less than this many bytes.
READ_AHEAD = 1 << 17
# A mix below this level (root mean square of full scale; -54 dB) is nearly silent. A channel is taken in its place when it
# is so many times louder: then the channels cancelled each other.
NEARLY_SILENT = 0.002
CANCELLED = 10
# The head of an ID3 tag: its version, its marks and its length in four bytes of seven bits.
_TAG = re.compile(rb"ID3[\2-\4]..[\0-\x7f]{4}", re.DOTALL)


class NoSound(Exception):
    """Nothing in the file could be read as sound."""


class _File:
    """The open file, as the media library reads it. The library gets no path to open and no protocol to open one with, so
    a play list or a script in a recording's clothes reads no other file and makes no request (FR-877). `begin`: the
    library sees the file from this byte on. `next`: the byte where the next joined file begins, once it is known."""

    def __init__(self, file, check_cancelled: Callable[[], None], begin: int = 0):
        self.name = file.name  # the library looks at the ending of the name when it guesses the form
        self._file, self._check, self.begin = file, check_cancelled, begin
        self.next: int | None = None
        file.seek(begin)

    def seek(self, to: int, whence: int = 0) -> int:
        return self._file.seek(to + self.begin if whence == 0 else to, whence) - self.begin

    def tell(self) -> int:
        return self._file.tell() - self.begin

    def read(self, size: int) -> bytes:
        self._check()
        return self._file.read(size)

    def find_next_ogg(self, after: int) -> None:
        """Looks for a joined Ogg file behind this byte; `next` is then its place. Its first page has the version 0, the
        mark of a beginning and the time 0."""
        back, size = self.tell(), 1 << 20
        at = after + 1
        while self.next is None:
            self.seek(at)
            data = self.read(size)
            i = data.find(b"OggS\0")
            while 0 <= i <= len(data) - 14:
                if data[i + 5] & 2 and data[i + 6:i + 14] == bytes(8):
                    self.next = self.begin + at + i
                    break
                i = data.find(b"OggS\0", i + 1)
            if len(data) < size:
                break
            at += size - 13  # a page's head can lie across two pieces
        self.seek(back)

    def tags(self) -> list[tuple[int, int]]:
        """(begin, end) of the ID3 tags in the file, as joined MP3 files have them in the middle. A tag's length stands in
        its head, and sound, another tag or the end of the file comes after it."""
        back, size = self.tell(), 1 << 20
        length = self.seek(0, 2)
        out: list[tuple[int, int]] = []
        for begin in range(0, length, size):
            self.seek(begin)
            for found in _TAG.finditer(self.read(size + 9)):
                at, head = begin + found.start(), found[0]
                if out and at < out[-1][1]:
                    continue
                end = at + 10 + (head[6] << 21 | head[7] << 14 | head[8] << 7 | head[9]) + (10 if head[5] & 16 else 0)
                self.seek(end)
                after = self.read(3)
                if end == length or after == b"ID3" or (len(after) == 3 and after[0] == 0xFF and after[1] >= 0xE0):
                    if out and out[-1][1] == at:
                        at = out.pop()[0]
                    out.append((at, end))
        self.seek(back)
        return out


def _packets(container, stream, source: _File, count: dict):
    """The packets of the sound up to the end of the file; a place that cannot be read is passed over. The library loses
    the rest of a joined Ogg file when its sound has another form or codec: the reading ends where the next file begins,
    `source.next`. It also takes bytes of a cover picture in the middle of joined MP3 files for sound: they are left out.
    (Its reader of raw AAC passes over such tags by itself, and the places that it gives are wrong after one.)"""
    import av

    errors = read_to = 0
    looked = container.format.name != "ogg"  # whether the next joined file has been looked for
    tags = source.tags()[::-1] if container.format.name == "mp3" else []
    while True:
        try:
            for packet in container.demux(stream):
                if not packet.size:  # an empty one tells the decoder that the file has ended
                    continue
                errors = 0
                if packet.pos is not None:
                    if not looked:  # behind the first sound: the streams of one file all begin before it
                        looked = True
                        source.find_next_ogg(packet.pos)
                    if source.next is not None and source.begin + packet.pos >= source.next:
                        return
                    while tags and tags[-1][1] <= packet.pos:
                        tags.pop()
                    if tags and tags[-1][0] <= packet.pos:
                        continue
                yield packet
            break
        except (av.error.FFmpegError, IndexError):  # IndexError: PyAV, when damage looked like a new stream
            count["unreadable"] += 1
            if source.next is not None and source.begin + source.tell() > source.next + READ_AHEAD:
                return
            errors = errors + 1 if source.tell() <= read_to else 1
            read_to = max(read_to, source.tell())
            if errors >= MAX_READ_ERRORS:
                break
    if not looked:
        source.find_next_ogg(0)


def _silences(changes: list[tuple[int, float]], stated: float | None, read: int,
              check_cancelled: Callable[[], None] = lambda: None) -> list[tuple[int, int]]:
    """(sample, number of samples) of the silences to put in. `changes`: from this sample on, the time stamps are so many
    seconds ahead of the samples read; `read`: the number of samples. A clock that goes back (joined files) is read on from
    where it was; so is one after whose jump the sound would not fit in the file's stated length or in MAX_SILENCE_SEC. A
    change is passed over when the clock is right again after it, or when it is turned back within SOON_SEC. A clock that then
    stands before the time it had without the jump is no such proof: that is the next of the joined files."""
    # A file that holds more sound than it states (joined files state the length of the first) limits only the jump's place.
    fits = stated is not None and read / SAMPLE_RATE <= stated + 1
    out: list[tuple[int, int]] = []
    ahead = 0.0  # the silence put in so far
    correction = 0.0  # what the file's clock is wrong by
    # A stretch of wrong time stamps is known by a right one that comes after it, however late. For that question alone, the
    # last change to each time (in hundredths of a second), so that no change looks at all the others.
    last = {round(stamp * 100): i for i, (_, stamp) in enumerate(changes)}
    for i, (at, stamp) in enumerate(changes):
        offset = stamp + correction
        jump = offset - ahead
        if abs(jump) <= SLACK_SEC:
            continue
        check_cancelled()
        right = (ahead - correction) * 100
        if any(last.get(n, -1) > i for n in range(math.ceil(right - SLACK_SEC * 100), math.floor(right + SLACK_SEC * 100) + 1)):
            continue
        soon = [x + correction for n, x in changes[i + 1:i + 1 + LOOK_AHEAD] if n <= at + SOON_SEC * SAMPLE_RATE]
        if any(ahead < x < offset - SLACK_SEC if jump > 0 else x > ahead for x in soon):
            continue
        too_long = stated is not None and (read if fits else at) / SAMPLE_RATE + offset > stated + 1
        if jump < 0 or offset > MAX_SILENCE_SEC or too_long:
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

    with open(path, "rb") as file:
        source: _File | None = _File(file, check_cancelled)
        layout = None  # that of the first part
        stated: float | None = 0.0
        clock = 0.0  # the end of the sound read so far, by its number of samples
        ahead = 0.0  # what the time stamps are ahead of it
        while source is not None:  # one turn for each part that the library has to open on its own
            try:
                container = av.open(source, mode="r", metadata_errors="ignore", container_options={"protocol_whitelist": "none"})
                if not container.streams.audio or container.streams.audio[0].codec_context is None:
                    container.close()
                    raise NoSound()
            except (av.error.FFmpegError, NoSound):
                if layout is None:
                    raise
                count["unreadable"] += 1  # a later part: the ones behind it may have sound
                source.find_next_ogg(0)
                source = None if source.next is None else _File(file, check_cancelled, source.next)
                continue
            with container:
                stream = container.streams.audio[0]
                if layout is None:
                    channels = stream.codec_context.channels
                    layout = stream.codec_context.layout.name if apart else "mono"
                joined_at = clock + ahead
                begin = None if container.start_time is None else container.start_time / av.time_base
                stated = None if container.duration is None or stated is None else joined_at + container.duration / av.time_base
                has_stamps = container.format.name not in WITHOUT_STAMPS
                damaged_sec = 0.0
                to_mono = resampler()

                def take(frames) -> None:
                    nonlocal begin, to_mono, clock, ahead
                    for frame in frames:
                        pts, frame.pts = frame.pts, None
                        try:
                            try:
                                put(to_mono.resample(frame))
                            except ValueError:  # joined files: the form of the sound has changed
                                put(to_mono.resample(None))
                                to_mono = resampler()
                                put(to_mono.resample(frame))
                        except (av.error.FFmpegError, ValueError):  # damage that decodes to an impossible form
                            count["damaged"] += 1
                            to_mono = resampler()
                            continue
                        now = damaged_sec
                        if has_stamps and pts is not None:
                            stamp = float(pts * stream.time_base)
                            begin = stamp if begin is None else begin
                            now = joined_at + stamp - begin - clock
                        if (pts is not None or not has_stamps) and abs(now - ahead) > SLACK_SEC:
                            ahead = now
                            changes.append((round(clock * SAMPLE_RATE), ahead))
                        clock += frame.samples / frame.sample_rate

                last_sound = time.monotonic()
                for packet in _packets(container, stream, source, count):
                    check_cancelled()
                    try:
                        frames = packet.decode()
                    except av.error.FFmpegError:
                        count["damaged"] += 1
                        damaged_sec += float((packet.duration or 0) * packet.time_base)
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
            source = None if source.next is None else _File(file, check_cancelled, source.next)

    check_cancelled()
    samples = np.frombuffer(raw.getbuffer(), dtype=np.int16).reshape(-1, channels if apart else 1)
    if not len(samples):
        raise NoSound()
    silences = _silences(changes, stated, len(samples), check_cancelled)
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
