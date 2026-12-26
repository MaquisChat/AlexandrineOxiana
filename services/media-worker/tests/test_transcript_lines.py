"""FR-1051: no speech is lost without a word, and the lines of a transcript lie where their words are.

The stand-in speech model behaves like the real one where it matters here: it picks ONE language for each stretch of 30
seconds and writes nothing for a turn in another language. The sound is made here: a turn is a tone, its pitch says the
language. The stand-in voice filter gives the loud stretches."""
from __future__ import annotations

import json
from types import SimpleNamespace

import numpy as np
import pytest

from ao_worker import sound, transcribe
from ao_worker.jobs import Job, JobCancelled, JobContext

RATE = transcribe.SAMPLE_RATE
PITCH = {"en": 400, "de": 800, "xx": 1600}  # xx: a sound that the voice filter takes for speech and that has no words


def talk(seconds: float, turns: list[tuple[float, float, str]]) -> np.ndarray:
    t = np.arange(int(seconds * RATE)) / RATE
    wave = np.zeros(len(t))
    for a, b, lang in turns:
        on = (t >= a) & (t < b)
        wave[on] = 0.5 * np.sin(2 * np.pi * PITCH[lang] * t[on])
    return (wave * 32767).astype(np.int16)


def turns_in(audio: np.ndarray) -> list[tuple[float, float, str]]:
    """The turns in the sound, to a tenth of a second."""
    step = RATE // 10
    out: list[tuple[float, float, str]] = []
    for i in range(len(audio) // step):
        part = audio[i * step:(i + 1) * step]
        if np.abs(part).max() < 0.1:
            continue
        pitch = np.argmax(np.abs(np.fft.rfft(part))) * 10
        lang = min(PITCH, key=lambda k: abs(PITCH[k] - pitch))
        if out and out[-1][2] == lang and abs(out[-1][1] - i / 10) < 0.01:
            out[-1] = (out[-1][0], (i + 1) / 10, lang)
        else:
            out.append((i / 10, (i + 1) / 10, lang))
    return out


def loudest_language(turns) -> str:
    spoken = [t for t in turns if t[2] != "xx"]
    if not spoken:
        return "en"
    return max(("en", "de"), key=lambda k: sum(b - a for a, b, lang in spoken if lang == k))


class Interpreter:
    """The stand-in speech model. `calls`: what it was asked for, with the length of the sound."""

    def __init__(self):
        self.calls: list[dict] = []

    def detect_language(self, audio):
        return loudest_language(turns_in(audio)), 0.99, []

    def transcribe(self, audio, language=None, multilingual=False, **how):
        self.calls.append({"seconds": len(audio) / RATE, "language": language, "multilingual": multilingual, **how})
        found = turns_in(audio)
        first = language or loudest_language([t for t in found if t[0] < 30])

        def lines():
            for w in range(0, int(len(audio) / RATE) + 1, 30):
                here = [(max(a, w), min(b, w + 30), lang) for a, b, lang in found if a < w + 30 and b > w]
                chosen = loudest_language(here) if multilingual else first
                for a, b, lang in found:
                    if w <= (a + b) / 2 < w + 30 and lang == chosen:  # a turn is written with the 30 s that hold its middle
                        yield line(a, b, f"{lang} words")

        return lines(), SimpleNamespace(language=first)


def line(start, end, text, words=None, **numbers):
    return SimpleNamespace(**{"start": start, "end": end, "text": text, "avg_logprob": -0.2, "no_speech_prob": 0.01,
                              "compression_ratio": 1.2, "words": words, **numbers})


@pytest.fixture
def write(monkeypatch, tmp_path):
    """The lines, the result's meta and the progress of a transcription of the sound by the model."""

    def run(samples, model, regions=None, on_progress=None, **params):
        monkeypatch.setattr(sound, "read_sound", lambda _p, _c: samples)
        monkeypatch.setattr(transcribe, "speech_regions", lambda a: regions if regions is not None else [(x, y) for x, y, _ in turns_in(a)])
        monkeypatch.setattr(transcribe, "speech_with_pauses", lambda a: [(x, y) for x, y, _ in turns_in(a)], raising=False)
        monkeypatch.setattr(transcribe, "_load_model", lambda *_a: model)
        src = tmp_path / "in.wav"
        src.write_bytes(b"RIFF")
        job = Job("j-1", "audio.transcribe", str(src), str(tmp_path / "out"), {"model": "tiny", "returnText": True, **params})
        ctx = JobContext(job)
        steps: list[float] = []
        told = ctx.progress

        def progress(value):
            steps.append(value)
            told(value)
            if on_progress:
                on_progress(job, value)

        ctx.progress = progress  # type: ignore[method-assign]
        result = transcribe.run(job, ctx)
        return SimpleNamespace(lines=json.loads(result["texts"]["segments.json"]), meta=result["meta"], steps=steps)

    return run


def spans(lines) -> list[tuple[float, float, str]]:
    return [(s["start"], s["end"], s["lang"]) for s in lines]


# ---------- speech that got no text is read once more ----------

INTERVIEW = [(0.0, 11.0, "de"), (11.5, 20.0, "en"), (20.5, 29.5, "de"), (30.0, 40.0, "de"), (40.5, 49.0, "en"), (49.5, 59.0, "de")]


def test_the_turns_of_the_other_language_are_read_once_more_and_labelled_with_their_own(write):
    model = Interpreter()
    got = write(talk(60, INTERVIEW), model)
    assert spans(got.lines) == INTERVIEW
    assert [s["text"] for s in got.lines] == [f"{lang} words" for _, _, lang in INTERVIEW]
    assert got.meta["detectedLanguages"] == ["de", "en"]
    assert [round(c["seconds"], 1) for c in model.calls] == [60.0, 8.5, 8.5]
    assert got.steps == sorted(got.steps)


def test_a_recording_in_one_language_is_read_once(write):
    model = Interpreter()
    turns = [(0.0, 11.0, "en"), (12.0, 13.5, "xx"), (14.0, 29.0, "en")]  # 1.5 s without text: too short to be read again
    got = write(talk(30, turns), model)
    assert spans(got.lines) == [turns[0], turns[2]]
    assert len(model.calls) == 1


def test_a_pause_between_two_lines_is_not_read_again(write):
    """The voice filter joins speech over pauses of less than 2 seconds, so such a pause lies in heard speech. Read alone,
    it got sentences that nobody said (seen with real models on a lecture in one language)."""

    class Invents(Interpreter):
        def transcribe(self, audio, **how):
            first = not self.calls
            lines, info = super().transcribe(audio, **how)
            return (lines if first else iter([line(0.0, 1.0, "Thank you.")])), info

    model = Invents()
    turns = [(0.0, 10.0, "en"), (11.0, 11.3, "xx"), (12.1, 20.0, "en")]
    got = write(talk(20, turns), model, regions=[(0.0, 20.0)])
    assert spans(got.lines) == [turns[0], turns[2]]
    assert len(model.calls) == 1


def test_a_stretch_is_read_again_only_where_its_voice_is(write):
    model = Interpreter()
    turns = [(0.0, 10.0, "de"), (11.5, 14.0, "en"), (15.5, 29.0, "de")]  # 2.5 s of voice in 5.5 s
    got = write(talk(30, turns), model, regions=[(0.0, 29.0)])
    assert spans(got.lines) == turns
    assert [round(c["seconds"], 1) for c in model.calls] == [30.0, 2.9]


@pytest.mark.parametrize("turns,neighbours", [
    ([(10.0, 10.8, "de"), (11.5, 14.0, "en"), (14.6, 15.0, "de")], (True, True)),  # bits of the lines on both sides
    ([(11.0, 11.8, "en"), (12.5, 15.0, "en")], (False, False)),  # its own first word, 1.8 s after the line
    ([(10.0, 12.5, "en"), (13.2, 14.0, "en")], (False, False)),  # its own last word, 1.8 s before the next line
])
def test_only_a_bit_of_speech_right_beside_a_line_can_be_that_lines(write, turns, neighbours):
    write(talk(1, []), Interpreter())  # puts the stand-in voice filter in place
    lines = [{"start": 0.0, "end": 10.0}, {"start": 15.0, "end": 25.0}]
    (stretch,) = transcribe.unread_stretches(talk(25, turns).astype(np.float32) / 32768, [(0.0, 25.0)], lines)
    assert stretch[2:] == neighbours


def test_the_second_reading_uses_the_language_that_a_person_named_and_not_the_one_it_hears(write):
    model = Interpreter()
    got = write(talk(30, INTERVIEW[:3]), model, language="de")
    assert [c["language"] for c in model.calls] == ["de", "de"]
    assert spans(got.lines) == [INTERVIEW[0], INTERVIEW[2]]


def test_with_one_language_for_all_the_one_found_first_is_kept(write, short_pieces):
    """`multilingual` off: one language for the whole recording, in the second reading and in every later piece."""
    model = Interpreter()
    turns = [(0.0, 20.0, "de"), (21.0, 29.0, "en"), (30.0, 49.0, "de"), (51.0, 69.0, "en"), (71.0, 79.0, "de")]
    write(talk(80, turns), model, multilingual=False)
    assert [c["language"] for c in model.calls] == [None, "de", "de", "de"]


def test_a_language_that_a_person_named_is_used_for_the_second_reading_too(write):
    model = Interpreter()

    class LosesTheFirstTurn(Interpreter):
        def transcribe(self, audio, **how):
            lines, info = super().transcribe(audio, **how)
            return (iter(list(lines)[1:]) if len(self.calls) == 1 else lines), info

    model = LosesTheFirstTurn()
    turns = [(0.0, 11.0, "de"), (12.0, 20.0, "de")]
    got = write(talk(21, turns), model, language="de")
    assert spans(got.lines) == turns
    assert [c["language"] for c in model.calls] == ["de", "de"]
    assert got.meta["detectedLanguages"] == ["de"]


def test_a_stretch_that_has_no_text_the_second_time_either_is_not_read_a_third_time(write):
    model = Interpreter()
    turns = [(0.0, 11.0, "en"), (12.0, 20.0, "xx"), (21.0, 29.0, "en")]
    got = write(talk(30, turns), model)
    assert spans(got.lines) == [turns[0], turns[2]]
    assert len(model.calls) == 2


def test_a_long_stretch_is_read_in_pieces_of_30_seconds_at_most(write):
    model = Interpreter()
    turns = [(0.0, 5.0, "de"), (5.0, 75.0, "xx"), (75.0, 80.0, "de")]
    write(talk(80, turns), model)
    assert len(model.calls) in (4, 5)
    assert all(c["seconds"] <= 30.01 for c in model.calls[1:])
    assert abs(sum(c["seconds"] for c in model.calls[1:]) - 70) < 0.2


def test_the_lines_of_the_second_reading_stay_inside_their_stretch(write):
    class Overruns(Interpreter):
        def transcribe(self, audio, **how):
            lines, info = super().transcribe(audio, **how)
            if len(self.calls) > 1:
                word = lambda a, b, w: SimpleNamespace(start=a, end=b, word=w, probability=0.9)  # noqa: E731
                lines = [line(-0.5, 4.0, "one two", [word(-0.5, 1.0, " one"), word(1.0, 4.0, " two")]),
                         line(4.0, 30.0, "three", [word(4.0, 30.0, " three")]), line(29.0, 30.0, "invented")]
            return iter(lines), info

    got = write(talk(30, INTERVIEW[:3]), Overruns())
    assert spans(got.lines) == [(0.0, 11.0, "de"), (11.5, 15.5, "en"), (15.5, 20.0, "en"), (20.5, 29.5, "de")]
    assert [(w["start"], w["end"]) for s in got.lines[1:3] for w in s["words"]] == [(11.5, 12.5), (12.5, 15.5), (15.5, 20.0)]


def test_a_word_of_the_next_line_does_not_decide_the_language_of_a_stretch(write):
    """The default model with a real interview: the line after a missing English turn began 0.7 s too late, that bit of
    German stood at the end of the stretch, and the whole stretch was taken for German: one invented line."""

    class BeginsLate(Interpreter):
        def detect_language(self, audio):
            return "de" if any(t[2] == "de" for t in turns_in(audio)) else "en", 0.99, []

        def transcribe(self, audio, **how):
            if not self.calls:
                super().transcribe(audio, **how)
                return iter([line(0.0, 10.4, "de words"), line(21.3, 29.5, "de words")]), SimpleNamespace(language="de")
            self.calls.append({"seconds": len(audio) / RATE, **how})
            found = turns_in(audio)
            chosen = how["language"] or ("de" if any(t[2] == "de" for t in found) else "en")
            return (line(a, b, f"{lang} words") for a, b, lang in found if lang == chosen), SimpleNamespace(language=chosen)

    got = write(talk(30, INTERVIEW[:3]), BeginsLate(), regions=[(0.0, 29.5)])
    assert [(round(a, 1), round(b, 1), lang) for a, b, lang in spans(got.lines)] == [(0.0, 10.4, "de"), (11.5, 20.0, "en"), (21.3, 29.5, "de")]


def test_the_second_reading_ends_when_its_time_is_used_up(write, monkeypatch, caplog):
    caplog.set_level("INFO", logger="ao_worker")
    clock = iter(range(0, 10**9, 1000))
    monkeypatch.setattr(transcribe, "_now", lambda: next(clock))  # every look at the clock is 1000 s later
    model = Interpreter()
    turns = [(float(k * 10), k * 10 + 9.0, "xx" if k % 2 else "en") for k in range(40)]
    got = write(talk(400, turns), model)
    assert 1 < len(model.calls) < 10
    assert [s for s in spans(got.lines)] == [t for t in turns if t[2] == "en"]
    assert any("left unread" in r.getMessage() for r in caplog.records)


def test_the_longest_stretches_are_read_first(write):
    model = Interpreter()
    turns = [(0.0, 5.0, "xx"), (6.0, 14.0, "en"), (15.0, 24.0, "xx"), (25.0, 33.0, "en"), (34.0, 37.0, "xx")]
    write(talk(40, turns), model)
    assert [round(c["seconds"]) for c in model.calls[1:]] == [9, 5, 3]


def test_a_cancel_after_the_last_line_of_a_stretch_is_noticed_before_the_next_stretch(write):
    class Cancels(Interpreter):
        job = None

        def transcribe(self, audio, **how):
            lines, info = super().transcribe(audio, **how)

            def then_cancelled():
                yield from lines
                if len(self.calls) == 2:
                    self.job.cancel_event.set()

            return then_cancelled(), info

    model = Cancels()
    with pytest.raises(JobCancelled):
        write(talk(60, INTERVIEW), model, on_progress=lambda job, _v: setattr(model, "job", job))
    assert len(model.calls) == 2


def test_a_cancel_is_noticed_before_each_stretch_of_the_second_reading(write):
    class Cancels(Interpreter):
        job = None

        def transcribe(self, audio, **how):
            if len(self.calls) == 1:
                self.job.cancel_event.set()
            return super().transcribe(audio, **how)

    model = Cancels()
    with pytest.raises(JobCancelled):
        write(talk(60, INTERVIEW), model, on_progress=lambda job, _v: setattr(model, "job", job))
    assert len(model.calls) == 2


# ---------- a line around a long pause ----------


def words(*spans_and_words):
    return [SimpleNamespace(start=a, end=b, word=w, probability=0.9) for a, b, w in spans_and_words]


class Says:
    """A speech model that writes the lines it was given, whatever it hears."""

    def __init__(self, *lines):
        self.lines = lines

    def detect_language(self, _audio):
        return "en", 0.99, []

    def transcribe(self, _audio, **_how):
        lines, self.lines = self.lines, ()
        return iter(lines), SimpleNamespace(language="en")


def test_a_line_around_a_long_pause_is_split_at_the_pause(write):
    pendulum = words((6.5, 7.0, " I"), (7.0, 7.8, " have"), (7.8, 8.9, " here"), (47.0, 47.4, " a"), (47.4, 49.1, " pendulum."))
    got = write(np.zeros(60 * RATE, dtype=np.int16), Says(line(6.5, 49.1, " I have here a pendulum.", pendulum, avg_logprob=-0.31)),
                regions=[(6.2, 9.2), (46.7, 49.5)])
    assert [(s["start"], s["end"], s["text"], s["flags"]) for s in got.lines] == [(6.5, 8.9, "I have here", []), (47.0, 49.1, "a pendulum.", [])]
    assert [w["word"] for s in got.lines for w in s["words"]] == [w.word for w in pendulum]
    assert [(s["avgLogprob"], s["noSpeechProb"], s["compressionRatio"], s["lang"]) for s in got.lines] == [(-0.31, 0.01, 1.2, "en")] * 2


def test_a_line_with_short_pauses_stays_one_line(write):
    slow = words((1.0, 2.0, " Well,"), (4.9, 6.0, " yes"), (8.9, 9.5, " indeed."))
    got = write(np.zeros(20 * RATE, dtype=np.int16), Says(line(0.8, 9.7, " Well, yes indeed.", slow)), regions=[(0.8, 9.7)])
    assert [(s["start"], s["end"], s["text"]) for s in got.lines] == [(0.8, 9.7, "Well, yes indeed.")]


def test_a_pause_of_a_little_more_than_three_seconds_splits_a_line(write):
    said = words((1.0, 2.0, " Well,"), (5.2, 6.0, " yes"))
    got = write(np.zeros(20 * RATE, dtype=np.int16), Says(line(0.8, 6.1, " Well, yes", said)), regions=[(0.8, 6.1)])
    assert [(s["start"], s["end"], s["text"]) for s in got.lines] == [(0.8, 2.0, "Well,"), (5.2, 6.1, "yes")]


def test_a_line_whose_words_are_not_its_text_is_not_split(write):
    said = words((1.0, 2.0, " Well,"), (15.0, 16.0, " yes"))
    got = write(np.zeros(20 * RATE, dtype=np.int16), Says(line(1.0, 16.0, " Well, oh yes", said)), regions=[(1.0, 16.0)])
    assert [(s["start"], s["end"], s["text"]) for s in got.lines] == [(1.0, 16.0, "Well, oh yes")]


def test_no_part_of_a_split_line_is_without_length(write):
    """The speech library gives some words the same begin and end. A line without length is no valid cue and is never the
    line that is playing. The part reaches a little into the pause beside it, where no other line is."""
    said = words((1.0, 1.0, " Yes."), (9.0, 9.0, " a"), (20.0, 20.0, " b"))
    got = write(np.zeros(30 * RATE, dtype=np.int16), Says(line(1.0, 20.0, " Yes. a b", said)), regions=[(1.0, 20.0)])
    assert [(s["start"], s["end"], s["text"]) for s in got.lines] == [(1.0, 1.1, "Yes."), (8.9, 9.0, "a"), (19.9, 20.0, "b")]
    assert [(w["start"], w["end"]) for s in got.lines for w in s["words"]] == [(1.0, 1.0), (9.0, 9.0), (20.0, 20.0)]


# ---------- a long recording is worked on in pieces ----------


@pytest.fixture
def short_pieces(monkeypatch):
    """Pieces of 40 to 60 seconds in place of 20 to 25 minutes."""
    monkeypatch.setattr(transcribe, "PIECE_MIN_SEC", 40, raising=False)
    monkeypatch.setattr(transcribe, "PIECE_MAX_SEC", 60, raising=False)


# Turns of 7 to 11 s with a pause of 0.6 s between them, the languages in no order: 300 s.
LONG_TALK = [(round(k * 10 + (k * 3 % 7) * 0.5, 1), round((k + 1) * 10 + ((k + 1) * 3 % 7) * 0.5 - 0.6, 1), "de" if k * k % 5 in (1, 2) else "en")
             for k in range(29)]


def test_a_recording_in_pieces_has_every_turn_at_its_time_and_in_its_language(write, short_pieces):
    model = Interpreter()
    got = write(talk(300, LONG_TALK), model)
    assert spans(got.lines) == LONG_TALK
    assert max(c["seconds"] for c in model.calls) <= 60
    assert abs(sum(c["seconds"] for c in model.calls if c["multilingual"]) - 300) < 0.01
    assert got.meta["durationSec"] == 300 and got.meta["detectedLanguages"] == ["en", "de"]
    assert got.steps == sorted(got.steps) and 0.9 < got.steps[-1] <= 0.95


def test_the_words_and_the_heard_speech_of_a_later_piece_have_the_times_of_the_recording(write, short_pieces):
    class WithWords(Interpreter):
        def transcribe(self, audio, **how):
            lines, info = super().transcribe(audio, **how)
            return (line(s.start, s.end, s.text, words((s.start, s.end, f" {s.text}")), no_speech_prob=0.9) for s in lines), info

    turns = [(float(a), a + 9.0, "en") for a in range(0, 200, 10)]
    got = write(talk(200, turns), WithWords())
    assert [(w["start"], w["end"]) for s in got.lines for w in s["words"]] == [(a, b) for a, b, _ in turns]
    assert {f for s in got.lines for f in s["flags"]} == {"repetition"}  # heard as speech, in every piece


def test_heard_speech_that_crosses_the_cut_ends_there(short_pieces):
    audio = talk(60, [(0.0, 50.0, "en"), (50.4, 60.0, "en")]).astype(np.float32) / 32768
    cut, heard = transcribe.cut_piece(audio, [(0.0, 60.0)])
    assert 50.0 < cut / RATE < 50.4 and heard == [(0.0, cut / RATE)]


def test_a_line_repeated_across_a_cut_is_marked(write, short_pieces):
    class Names(Interpreter):
        def transcribe(self, audio, **how):
            first = not self.calls
            lines, info = super().transcribe(audio, **how)
            names = ["one", "two", "three", "four", "again"] if first else ["again", "again", "six", "seven"]
            return (line(s.start, s.end, name) for s, name in zip(lines, names)), info

    turns = [(float(a), a + 9.0, "en") for a in range(0, 90, 10)]
    got = write(talk(90, turns), Names())
    assert [s["text"] for s in got.lines] == ["one", "two", "three", "four", "again", "again", "again", "six", "seven"]
    assert [s["flags"] for s in got.lines] == [[]] * 4 + [["repetition"]] * 3 + [[]] * 2


def test_a_cancel_is_noticed_between_the_pieces(write, short_pieces):
    model = Interpreter()
    with pytest.raises(JobCancelled):
        write(talk(200, [(float(a), a + 9.0, "en") for a in range(0, 200, 10)]), model,
              on_progress=lambda job, value: value > 0.2 and job.cancel_event.set())
    assert len(model.calls) == 1


def test_an_hour_reaches_the_speech_library_in_pieces_of_20_to_25_minutes(write):
    model = Says()
    lengths = []
    real = model.transcribe
    model.transcribe = lambda audio, **how: lengths.append(len(audio) / RATE / 60) or real(audio, **how)
    got = write(np.zeros(3600 * RATE, dtype=np.int16), model, regions=[])
    assert got.meta["durationSec"] == 3600
    assert len(lengths) == 3 and all(20 <= n <= 25 for n in lengths[:-1]) and abs(sum(lengths) - 60) < 1e-6
