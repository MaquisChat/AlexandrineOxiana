"""audio.transcribe: faster-whisper with VAD, per-segment language and hallucination flags.

Output (in the `output` dir): `transcript.vtt` and `segments.json` (see README). With `returnText` (FR-825 point 4)
the two texts come back in the result's `texts` instead, and nothing is written. Models live in
`AO_MODELS_DIR`, installed by the first-use tools dialogue (tools.py); a missing one fails the job with
TOOL_NOT_INSTALLED. A transcription uses every CPU core.
"""
from __future__ import annotations

import json
import logging
import os
import threading
import time
from pathlib import Path

from . import sound
from .hallucination import flag_segments
from .jobs import Job, JobCancelled, JobContext, JobError

log = logging.getLogger("ao_worker.transcribe")

# The speech models the app accepts: the same list as SPEECH_MODELS in packages/shared (R158;
# tests/test_tools.py fails when they differ).
MODELS = ("large-v3", "medium", "small", "tiny")
COMPUTE_TYPES = ("int8", "float16")
DEFAULTS = {
    # model: DEFAULT_SPEECH_MODEL in packages/shared (R158; tests/test_tools.py checks).
    "model": "medium", "language": "auto", "multilingual": True, "vad": True, "computeType": "int8",
    "wordTimestamps": True,
    # FR-825 point 4: the two texts are returned in the result (`texts`), not written (an encrypted project's job).
    "returnText": False,
}
SAMPLE_RATE = sound.SAMPLE_RATE
WINDOW_SEC = 30
MIN_WINDOW_SPEECH_SEC = 1.0
# FR-1051: the speech library needs about 3.3 GB for each hour it is given at once, so a longer recording is given to it in
# pieces: each is cut in a silence between these two lengths. A recording no longer than the second one is one piece.
PIECE_MIN_SEC = 20 * 60
PIECE_MAX_SEC = 25 * 60
# FR-1051: speech of at least this length (its pauses not counted) without a line of text is read once more, in pieces of
# WINDOW_SEC at most. The second reading may take this many times as long as the first one took (and MIN_AGAIN_SEC in any case).
MIN_UNREAD_SEC = 2.0
AGAIN_SHARE = 2.0
# The language of such a stretch is found without the bit of speech, up to MAX_EDGE_SEC and a pause, next to another line.
MAX_EDGE_SEC = 1.5
PAUSE_SEC = 0.3
# Such a stretch is read from so much before its voice to so much after it.
VOICE_PAD_SEC = 0.2
MIN_AGAIN_SEC = 60.0
# A line is split where two of its words lie further apart than this (FR-1051).
MAX_WORD_GAP_SEC = 3.0
# The least length of a part of such a line: the speech library gives some words the same begin and end.
MIN_PART_SEC = 0.1
_now = time.monotonic

_model_lock = threading.Lock()
_model_cache: dict = {}


def language_codes() -> frozenset[str]:
    """Language codes faster-whisper's multilingual models accept."""
    from faster_whisper.tokenizer import _LANGUAGE_CODES

    return frozenset(_LANGUAGE_CODES)


def models_dir() -> Path:
    d = os.environ.get("AO_MODELS_DIR")
    if d:
        return Path(d)
    base = Path(os.environ.get("XDG_CACHE_HOME") or Path.home() / ".cache")
    return base / "ao-worker" / "models"


# What the researcher can do about a model on disk that cannot be read or loaded (FR-254).
_REINSTALL = "remove it and install it again from the Optional tools screen"


def model_path(name: str) -> str:
    """The model's folder in `models_dir()`. A model already on disk is used with no network contact
    at all (R144). An absent model is never downloaded here: the job fails with TOOL_NOT_INSTALLED
    naming the tool (`speech-<name>`), which the first-use tools dialogue installs (tools.py)."""
    from faster_whisper.utils import _MODELS, download_model

    from .tools import not_installed

    folder = models_dir()
    cache = str(folder)
    # Hugging Face cache layout: <models dir>/models--<owner>--<repo>/snapshots/<revision>/
    repo = folder / ("models--" + _MODELS[name].replace("/", "--"))

    def unreadable() -> JobError:
        # The FOLDER cannot be read: installing the model again would not help (FR-254, R467 M8). No path.
        log.warning("the speech models folder cannot be read; not downloading")
        return JobError(
            "MODEL_UNAVAILABLE",
            f"the folder that holds the speech models could not be read, so the {name} model could not be used; "
            "check that the folder can be read, then try again",
            tool=f"speech-{name}",
        )

    # Asked of the system, so that a folder that exists but cannot be listed or searched is told apart
    # from one that is not there (R481 b): only "no such file" is "not installed".
    try:
        with os.scandir(folder):
            pass
    except FileNotFoundError:
        log.info("the %s speech model is not installed", name)
        raise not_installed(f"speech-{name}") from None
    except OSError:  # not a folder, or no permission to list it
        raise unreadable() from None
    try:
        os.lstat(repo)
    except FileNotFoundError:
        log.info("the %s speech model is not installed", name)
        raise not_installed(f"speech-{name}") from None
    except OSError:  # the folder cannot be searched
        raise unreadable() from None
    if not os.access(folder, os.R_OK | os.X_OK):
        raise unreadable()
    try:
        path = download_model(name, cache_dir=cache, local_files_only=True)
    except Exception as e:  # noqa: BLE001 - reported, never answered with a download
        damaged = type(e).__name__ == "IncompleteSnapshotError"
        log.warning("the %s speech model on disk is unusable (%s); not downloading", name, type(e).__name__)
        raise JobError(
            "MODEL_UNAVAILABLE",
            f"the {name} model on disk is incomplete or damaged; install it again from the Optional tools screen"
            if damaged else f"the {name} model on disk could not be read; {_REINSTALL}",
            type(e).__name__,
            tool=f"speech-{name}",
        ) from e
    # FR-875: every file the model's install writes must be there; without tokenizer.json the speech library would ask
    # its hub for one. The list is the install's own (toolpins.MODEL_PINS), model.bin among them.
    from .toolpins import MODEL_PINS

    for file_name, _sha, _size in MODEL_PINS[name][1]:
        if not (Path(path) / file_name).is_file():
            log.warning("the %s speech model on disk has no %s; not downloading", name, file_name)
            raise JobError("MODEL_UNAVAILABLE",
                           f"the {name} model on disk is incomplete or damaged; install it again from the Optional tools screen",
                           tool=f"speech-{name}")
    return path


def _load_model(name: str, compute_type: str):
    """One model kept in memory (the last one used); large models are too big to keep several."""
    from faster_whisper import WhisperModel

    key = (name, compute_type)
    with _model_lock:
        if key not in _model_cache:
            _model_cache.clear()
            path = model_path(name)
            try:
                # A folder path: faster-whisper loads it as is and never calls the hub.
                _model_cache[key] = WhisperModel(path, device="auto", compute_type=compute_type, cpu_threads=os.cpu_count() or 4)
            except (JobError, JobCancelled):  # already an answer of the worker's own: passed on as it is (FR-894)
                raise
            except ValueError as e:  # e.g. float16 on a CPU without support
                raise JobError("INVALID_PARAMS", f"compute type {compute_type} is not supported on this device") from e
            except (OSError, RuntimeError) as e:  # damaged or incomplete model files
                raise JobError("MODEL_UNAVAILABLE", f"the {name} model on disk could not be loaded; {_REINSTALL}", type(e).__name__) from e
            except Exception as e:  # e.g. an empty or broken tokenizer.json (FR-875): the same failure, not INTERNAL
                raise JobError("MODEL_UNAVAILABLE", f"the {name} model on disk could not be loaded; {_REINSTALL}", type(e).__name__) from e
        return _model_cache[key]


def speech_regions(audio) -> list[tuple[float, float]]:
    """Speech regions in seconds from faster-whisper's Silero VAD."""
    from faster_whisper.vad import VadOptions, get_speech_timestamps

    return [(c["start"] / SAMPLE_RATE, c["end"] / SAMPLE_RATE) for c in get_speech_timestamps(audio, VadOptions())]


def speech_with_pauses(audio) -> list[tuple[float, float]]:
    """As `speech_regions`, with every pause of PAUSE_SEC left out (there: only those of 2 seconds)."""
    from faster_whisper.vad import VadOptions, get_speech_timestamps

    options = VadOptions(min_silence_duration_ms=int(PAUSE_SEC * 1000), speech_pad_ms=0)
    return [(c["start"] / SAMPLE_RATE, c["end"] / SAMPLE_RATE) for c in get_speech_timestamps(audio, options)]


def cut_piece(audio, regions) -> tuple[int, list[tuple[float, float]]]:
    """(samples, speech regions) of a piece out of the PIECE_MAX_SEC of `audio`: cut in the middle of the longest silence
    after PIECE_MIN_SEC or, when the voice filter found none, at the quietest place there."""
    begins = [0.0, *(b for _, b in regions)]
    ends = [*(a for a, _ in regions), len(audio) / SAMPLE_RATE]
    silences = [(max(a, PIECE_MIN_SEC), b) for a, b in zip(begins, ends) if b > max(a, PIECE_MIN_SEC)]
    if silences:
        a, b = max(silences, key=lambda x: x[1] - x[0])
        cut = int((a + b) / 2 * SAMPLE_RATE)
    else:
        cut = quietest(audio, PIECE_MIN_SEC, len(audio) / SAMPLE_RATE)
    end = cut / SAMPLE_RATE
    return cut, [(a, min(b, end)) for a, b in regions if a < end]


def quietest(audio, begin: float, end: float) -> int:
    """The sample in the middle of the quietest tenth of a second between these seconds."""
    import numpy as np

    step = SAMPLE_RATE // 10
    first = int(begin * SAMPLE_RATE)
    part = audio[first:int(end * SAMPLE_RATE)]
    loud = np.abs(part[: len(part) // step * step]).reshape(-1, step).mean(axis=1)
    return first + (int(np.argmin(loud)) if len(loud) else 0) * step + step // 2


def window_languages(model, audio, regions, fallback: str, check_cancelled=None) -> list[str]:
    """Language per 30 s window, detected on that window's speech (fallback when it has too little).

    `check_cancelled` (FR-825) is called before each window: a cancelled job stops within one window."""
    import numpy as np

    n_windows = max(1, -(-len(audio) // (WINDOW_SEC * SAMPLE_RATE)))
    out = []
    for w in range(n_windows):
        if check_cancelled is not None:
            check_cancelled()
        ws, we = w * WINDOW_SEC, (w + 1) * WINDOW_SEC
        chunks = [audio[int(max(a, ws) * SAMPLE_RATE): int(min(b, we) * SAMPLE_RATE)] for a, b in regions if b > ws and a < we]
        speech = np.concatenate(chunks) if chunks else np.zeros(0, dtype=audio.dtype)
        if len(speech) < MIN_WINDOW_SPEECH_SEC * SAMPLE_RATE:
            out.append(fallback)
            continue
        lang, _prob, _all = model.detect_language(speech)
        out.append(lang)
    return out


def _line(s, with_words: bool) -> dict:
    """A line of the speech library as this job keeps it."""
    item = {
        "start": round(s.start, 3), "end": round(s.end, 3), "text": s.text.strip(),
        "avgLogprob": s.avg_logprob, "noSpeechProb": s.no_speech_prob, "compressionRatio": s.compression_ratio,
    }
    if with_words and s.words:
        item["words"] = [{"start": round(w.start, 3), "end": round(w.end, 3), "word": w.word, "probability": w.probability} for w in s.words]
    return item


def _moved(line: dict, offset: float) -> dict:
    """The line of a piece that begins `offset` seconds into the recording, at its times in the recording."""
    if not offset:
        return line
    at = lambda x: {**x, "start": round(x["start"] + offset, 3), "end": round(x["end"] + offset, 3)}  # noqa: E731
    return at(line) | ({"words": [at(w) for w in line["words"]]} if "words" in line else {})


def split_at_pauses(line: dict) -> list[dict]:
    """The line cut where two neighbouring words lie more than MAX_WORD_GAP_SEC apart, by the times of its own words; each
    part keeps the numbers of the line. A line without words, or whose words are not its text, stays as it is."""
    words = line.get("words") or []
    cuts = [i for i in range(1, len(words)) if words[i]["start"] - words[i - 1]["end"] > MAX_WORD_GAP_SEC]
    if not cuts or "".join(w["word"] for w in words).strip() != line["text"]:
        return [line]
    out = []
    for a, b in zip([0, *cuts], [*cuts, len(words)]):
        part = words[a:b]
        start, end = part[0]["start"] if a else line["start"], part[-1]["end"] if b < len(words) else line["end"]
        if end - start < MIN_PART_SEC:  # it is made longer into the pause beside it, where no line is
            start, end = (round(end - MIN_PART_SEC, 3), end) if a else (start, round(start + MIN_PART_SEC, 3))
        out.append({**line, "text": "".join(w["word"] for w in part).strip(), "words": part, "start": start, "end": end})
    return out


def unread_stretches(audio, regions, lines: list[dict]) -> list[tuple[float, float, bool, bool]]:
    """The stretches with MIN_UNREAD_SEC or more of speech and no line, in seconds, and whether a line lies right before and
    right after. The voice filter's `regions` join speech over pauses of up to 2 seconds, and a model that is given a pause
    writes sentences that nobody said; so the voice in the stretch itself is measured, and the stretch is cut to it. One
    longer than WINDOW_SEC, the most the model takes at once, is cut at its quietest places."""
    free = []
    taken = sorted((s["start"], s["end"]) for s in lines)
    for begin, end in regions:
        at = begin
        for a, b in taken:
            if b <= at or a >= end:
                continue
            free.append((at, a, at > begin, True))
            at = b
        free.append((at, end, at > begin, False))
    out = []
    for a, b, after_line, before_line in free:
        if b - a < MIN_UNREAD_SEC:
            continue
        voice = speech_with_pauses(audio[int(a * SAMPLE_RATE):int(b * SAMPLE_RATE)])
        if sum(y - x for x, y in voice) < MIN_UNREAD_SEC:
            continue
        after_line, before_line = after_line and voice[0][1] < MAX_EDGE_SEC, before_line and b - a - voice[-1][0] < MAX_EDGE_SEC
        a, b = max(a, a + voice[0][0] - VOICE_PAD_SEC), min(b, a + voice[-1][1] + VOICE_PAD_SEC)
        while b - a > WINDOW_SEC:
            cut = quietest(audio, a + WINDOW_SEC * 2 / 3, a + WINDOW_SEC) / SAMPLE_RATE
            out.append((a, cut, after_line, False))
            a, after_line = cut, False
        out.append((a, b, after_line, before_line))
    return out


def own_language(model, audio, after_line: bool, before_line: bool) -> str:
    """The language of a stretch of speech, found without the bits at an end where a line lies next to it. The times of lines
    are not exact to the word, and one word of the neighbour's language is enough for the model to take the whole stretch
    for that language, and to translate it."""
    parts = speech_with_pauses(audio)
    if after_line and len(parts) > 1 and parts[0][1] < MAX_EDGE_SEC:
        parts = parts[1:]
    if before_line and len(parts) > 1 and len(audio) / SAMPLE_RATE - parts[-1][0] < MAX_EDGE_SEC:
        parts = parts[:-1]
    inner = audio[int(parts[0][0] * SAMPLE_RATE):int(parts[-1][1] * SAMPLE_RATE)] if parts else audio
    return model.detect_language(inner if len(inner) >= MIN_WINDOW_SPEECH_SEC * SAMPLE_RATE else audio)[0]


def read_again(model, audio, regions, lines: list[dict], language: str | None, with_words: bool, limit_sec: float, check_cancelled) -> list[dict]:
    """The lines of the speech that got no text (FR-1051): the model picks one language for each 30 seconds and can leave out
    whole turns in another one. Each stretch is read once, on its own, in `language` or, without one, in the language
    found in it. Its lines stay inside it, so they overlap no other line. The longest stretches come first; when
    `limit_sec` is used up the rest stays unread."""
    begun = _now()
    out: list[dict] = []
    stretches = sorted(unread_stretches(audio, regions, lines), key=lambda x: x[0] - x[1])
    for i, (a, b, after_line, before_line) in enumerate(stretches):
        check_cancelled()
        if _now() - begun > limit_sec:
            log.warning("the second reading used up its time: %d of %d stretches of speech left unread", len(stretches) - i, len(stretches))
            break
        part = audio[int(a * SAMPLE_RATE):int(b * SAMPLE_RATE)]
        lang = language or own_language(model, part, after_line, before_line)
        found, _info = model.transcribe(part, language=lang, multilingual=False, vad_filter=False, word_timestamps=with_words)
        inside = lambda t: round(min(max(a + t, a), b), 3)  # noqa: E731, B023 - used in this turn only
        for s in found:
            check_cancelled()
            item = _line(s, with_words)
            item["start"], item["end"] = inside(item["start"]), inside(item["end"])
            if item["end"] <= item["start"]:
                continue
            for w in item.get("words", []):
                w["start"], w["end"] = inside(w["start"]), inside(w["end"])
            out.extend(split_at_pauses({**item, "lang": lang}))
    return out


def _ts(t: float) -> str:
    ms = int(round(t * 1000))
    h, ms = divmod(ms, 3_600_000)
    m, ms = divmod(ms, 60_000)
    s, ms = divmod(ms, 1000)
    return f"{h:02d}:{m:02d}:{s:02d}.{ms:03d}"


def to_vtt(segments: list[dict]) -> str:
    parts = ["WEBVTT", ""]
    for s in segments:
        if s["flags"]:
            parts += [f"NOTE flags: {', '.join(s['flags'])}", ""]
        text = s["text"].replace("-->", "->").strip() or "…"
        parts += [f"{_ts(s['start'])} --> {_ts(s['end'])}", text, ""]
    return "\n".join(parts)


def run(job: Job, ctx: JobContext) -> dict:
    import faster_whisper  # noqa: F401 - without the speech library nothing is read
    import numpy as np

    p = {**DEFAULTS, **job.params}
    src = Path(job.input)
    out = Path(job.output)
    if not src.is_file():
        raise JobError("INPUT_NOT_FOUND", "the input file does not exist")
    # FR-825: a cancel is looked for between every stage (a lock of the project asks for one; the app has removed the
    # job's folder and waits for the job to end): before and after the decoding and the model's loading, between the
    # windows of the language detection and the segments of the flagging, and before anything is written.
    ctx.check_cancelled()
    try:
        samples = sound.read_sound(str(src), ctx.check_cancelled)
    except JobCancelled:
        raise
    except Exception as e:  # PyAV raises its own error types for undecodable input
        raise JobError("UNSUPPORTED_INPUT", "the input has no decodable audio") from e
    duration = len(samples) / SAMPLE_RATE
    ctx.check_cancelled()
    language = None if p["language"] == "auto" else p["language"]
    named = language
    multilingual = bool(p["multilingual"]) and language is None
    with_words = bool(p["wordTimestamps"])
    model = None
    raw: list[dict] = []
    regions: list[tuple[float, float]] = []
    at = 0
    while at < len(samples):
        # One piece: its times are its own until its lines are done; `at` is where it begins in the recording.
        ctx.check_cancelled()
        audio = samples[at:at + PIECE_MAX_SEC * SAMPLE_RATE].astype(np.float32) / 32768.0
        heard = speech_regions(audio)
        if at + len(audio) < len(samples):
            size, heard = cut_piece(audio, heard)
            audio = audio[:size]
        offset = at / SAMPLE_RATE
        if model is None:
            ctx.progress(0.02)
            ctx.check_cancelled()
            model = _load_model(p["model"], p["computeType"])
            ctx.progress(0.05)
        ctx.check_cancelled()

        begun = _now()
        seg_iter, info = model.transcribe(
            audio,
            language=language,
            multilingual=multilingual,
            vad_filter=bool(p["vad"]),
            word_timestamps=with_words,
        )
        lines = []
        for s in seg_iter:
            ctx.check_cancelled()
            lines.extend(split_at_pauses(_line(s, with_words)))
            if duration > 0:
                ctx.progress(0.05 + 0.9 * min(1.0, (offset + min(s.end, len(audio) / SAMPLE_RATE)) / duration))

        # Without a named language each stretch gets its own; with `multilingual` off the recording has one, the one found first.
        again = read_again(model, audio, heard, lines, None if multilingual else language or info.language, with_words,
                           max(MIN_AGAIN_SEC, AGAIN_SHARE * (_now() - begun)), ctx.check_cancelled)

        if named is not None:
            seg_lang = lambda s: named  # noqa: E731
        else:
            langs = window_languages(model, audio, heard, info.language, ctx.check_cancelled) if lines else []
            seg_lang = lambda s: langs[min(len(langs) - 1, int(((s["start"] + s["end"]) / 2) // WINDOW_SEC))]  # noqa: E731, B023
        for s in lines:
            s["lang"] = seg_lang(s)
        lines = sorted(lines + again, key=lambda s: s["start"]) if again else lines
        if not multilingual and language is None and lines:
            language = info.language
        raw += [_moved(s, offset) for s in lines]
        regions += [(a + offset, b + offset) for a, b in heard]
        at += len(audio)

    ctx.check_cancelled()
    flagged = flag_segments(raw, regions, ctx.check_cancelled)
    ordered = [
        {k: s[k] for k in ("start", "end", "text", "lang", "avgLogprob", "noSpeechProb", "compressionRatio", "flags")}
        | ({"words": s["words"]} if "words" in s else {})
        for s in flagged
    ]
    detected: list[str] = []
    for s in ordered:
        if s["lang"] not in detected:
            detected.append(s["lang"])

    ctx.check_cancelled()
    seg = json.dumps(ordered, ensure_ascii=False, indent=1)
    vtt = to_vtt(ordered)
    flagged_count = sum(1 for s in ordered if s["flags"])
    meta = {"model": p["model"], "detectedLanguages": detected, "durationSec": round(duration, 3), "flaggedCount": flagged_count}
    if p["returnText"]:
        # FR-825 point 4: nothing is written. Encoded strictly, as `write_text` would: a text the files could not hold
        # fails the job the same way (INTERNAL).
        seg.encode("utf-8")
        vtt.encode("utf-8")
        log.info("transcription job %s: %d segments, %d flagged", job.id, len(ordered), flagged_count)
        return {"output": str(out), "meta": meta, "texts": {"segments.json": seg, "transcript.vtt": vtt}}
    out.mkdir(exist_ok=True)
    (out / "segments.json").write_text(seg, encoding="utf-8")
    (out / "transcript.vtt").write_text(vtt, encoding="utf-8")
    log.info("transcription job %s: %d segments, %d flagged", job.id, len(ordered), flagged_count)
    return {"output": str(out), "meta": meta}
