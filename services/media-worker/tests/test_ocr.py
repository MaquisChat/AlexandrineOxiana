import json
import os
import tempfile
import time
from pathlib import Path

import pytest

from conftest import FAKE_BIN, require_binaries


def made_pdf(path: Path, pages: list[tuple[str | None, str | None]], form: str | None = None) -> Path:
    """One page for each (word in a picture, typed line), either may be None. `form`: "text" adds a field to fill in,
    "signature" a signature field that is signed (as signing programs leave it: a value and SigFlags 3)."""
    import pikepdf
    from pikepdf import Array, Dictionary, Name, String
    from PIL import Image, ImageDraw, ImageFont

    with pikepdf.new() as pdf:
        font = pdf.make_indirect(Dictionary(Type=Name.Font, Subtype=Name.Type1, BaseFont=Name.Helvetica))
        for word, line in pages:
            pdf.add_blank_page(page_size=(612, 792))
            page = pdf.pages[-1]
            page.Resources = Dictionary(Font=Dictionary(F1=font), XObject=Dictionary())
            content = b""
            if word:
                img = Image.new("L", (1700, 2200), 255)
                ImageDraw.Draw(img).text((200, 300), word, fill=0, font=ImageFont.load_default(size=160))
                page.Resources.XObject.Im = pdf.make_stream(img.tobytes(), Type=Name.XObject, Subtype=Name.Image, Width=1700, Height=2200, ColorSpace=Name.DeviceGray, BitsPerComponent=8)
                content += b"q 612 0 0 792 0 0 cm /Im Do Q\n"
            if line:
                content += b"BT /F1 12 Tf 60 40 Td (" + line.encode() + b") Tj ET\n"
            page.Contents = pdf.make_stream(content)
        if form:
            page = pdf.pages[0]
            field = Dictionary(Type=Name.Annot, Subtype=Name.Widget, T=String("Field1"), F=4, P=page.obj)
            if form == "signature":
                field.FT = Name.Sig
                field.Rect = Array([0, 0, 0, 0])
                field.V = pdf.make_indirect(Dictionary(Type=Name.Sig, Filter=Name("/Adobe.PPKLite"), SubFilter=Name("/adbe.pkcs7.detached"), Contents=String(b"\0" * 64), ByteRange=Array([0, 10, 20, 30]), M=String("D:20240607120000Z")))
            else:
                field.FT = Name.Tx
                field.Rect = Array([60, 700, 200, 720])
            ref = pdf.make_indirect(field)
            page.Annots = Array([ref])
            pdf.Root.AcroForm = Dictionary(Fields=Array([ref]), **({"SigFlags": 3} if form == "signature" else {}))
        pdf.save(path)
    return path


def stand_in(monkeypatch, tmp_path, *answers: dict):
    """The stand-in program ends as told, call by call; gives back its calls' arguments. `tesseract` is only named."""
    told = tmp_path / "answers.json"
    told.write_text(json.dumps(answers))
    bin_ = tmp_path / "bin"
    bin_.mkdir()
    # As the real one answers: the languages it has data for.
    (bin_ / "tesseract").write_text("#!/bin/sh\necho 'List of available languages in \"/data/\" (2):'\nfor l in ${FAKE_TESSERACT_LANGS-eng osd}; do echo $l; done\n")
    (bin_ / "tesseract").chmod(0o755)
    monkeypatch.setenv("AO_OCRMYPDF_BIN", str(FAKE_BIN / "fake-ocrmypdf"))
    monkeypatch.setenv("FAKE_OCR_ANSWERS", str(told))
    monkeypatch.setenv("PATH", f"{bin_}{os.pathsep}{os.environ['PATH']}")
    calls = Path(f"{told}.calls")
    return lambda: [json.loads(l) for l in calls.read_text().splitlines()] if calls.exists() else []


STAMP = "Digitised by the town library, 2019"
REFUSES_FORM = {"exit": 2, "stderr": "This PDF has a user fillable form. --redo-ocr (or --mode redo) is not currently possible on such files."}


def test_image_only_pdf_gets_sidecar_text(worker, image_pdf, tmp_path):
    require_binaries("tesseract", "gs")
    out = tmp_path / "ocr.pdf"
    job = worker.run("pdf.ocr", str(image_pdf), str(out), {"languages": ["eng"]}, timeout=300)
    assert job["status"] == "done", job
    assert out.exists() and out.read_bytes().startswith(b"%PDF")
    sidecar = Path(str(out) + ".txt")
    assert "ARCHIVE" in sidecar.read_text()
    meta = job["result"]["meta"]
    assert meta["pages"] == 1
    assert "ARCHIVE" in meta["sidecarText"]


def test_rejects_bad_language_code(worker, image_pdf, tmp_path):
    status, body = worker.request("POST", "/jobs", {"type": "pdf.ocr", "input": str(image_pdf), "output": str(tmp_path / "o.pdf"), "params": {"languages": ["eng; rm -rf /"]}})
    assert status == 400


def test_cancelled_ocr_leaves_no_temp_copies(worker, image_pdf, tmp_path, monkeypatch):
    """Child tools write their temporary copies (here: of the input) into the job's private workdir, never the system temp, and it is removed on cancel."""
    record = tmp_path / "record.txt"
    monkeypatch.setenv("AO_OCRMYPDF_BIN", str(FAKE_BIN / "fake-ocrmypdf"))
    monkeypatch.setenv("FAKE_OCR_RECORD", str(record))
    out_dir = tmp_path / "out"
    job_id = worker.submit("pdf.ocr", str(image_pdf), str(out_dir / "ocr.pdf"), {})
    deadline = time.monotonic() + 15
    while not record.exists() and time.monotonic() < deadline:
        time.sleep(0.05)
    copy = Path(record.read_text())
    assert copy.exists()
    workdir = copy.parent.parent
    assert workdir.parent == out_dir and workdir.name == f".work-{job_id}"
    assert (workdir.stat().st_mode & 0o777) == 0o700
    assert Path(tempfile.gettempdir()) not in (copy.parent, copy.parent.parent)

    worker.request("POST", f"/jobs/{job_id}/cancel")
    assert worker.wait(job_id, 15)["status"] == "cancelled"
    assert not copy.exists() and not workdir.exists()
    assert not (Path(tempfile.gettempdir()) / "ocrmypdf.io.fake").exists()
    assert list(out_dir.iterdir()) == []


# ---------- FR-1059: scans as archives, offices and older programs make them ----------


def test_a_scan_among_typed_pages_is_read_and_the_programs_remarks_are_not_stored(worker, tmp_path):
    require_binaries("tesseract")
    src = made_pdf(tmp_path / "in.pdf", [(None, "Cover sheet of the archive"), ("ARCHIVE", None), (None, "A typed page behind it")])
    out = tmp_path / "ocr.pdf"
    job = worker.run("pdf.ocr", str(src), str(out), {}, timeout=300)
    assert job["status"] == "done", job
    text = job["result"]["meta"]["sidecarText"]
    assert "ARCHIVE" in text
    assert "[" not in text, text
    assert Path(f"{out}.txt").read_text(encoding="utf-8") == text


def test_a_scan_with_a_typed_line_on_every_page_is_read(worker, tmp_path):
    require_binaries("tesseract")
    line = "Digitised by the town library, 2019"
    src = made_pdf(tmp_path / "in.pdf", [("ARCHIVE", line), ("LEDGER", line)])
    job = worker.run("pdf.ocr", str(src), str(tmp_path / "ocr.pdf"), {}, timeout=300)
    assert job["status"] == "done", job
    pages = job["result"]["meta"]["sidecarText"].split("\f")
    assert len(pages) == 2 and "ARCHIVE" in pages[0] and "LEDGER" in pages[1], pages


def test_a_scan_with_a_form_to_fill_in_is_read(worker, tmp_path):
    """The program refuses to read around typed text in such a file: it is given a copy without the form."""
    require_binaries("tesseract")
    src = made_pdf(tmp_path / "in.pdf", [("ARCHIVE", None), (None, "A typed page"), ("LEDGER", STAMP)], form="text")
    job = worker.run("pdf.ocr", str(src), str(tmp_path / "ocr.pdf"), {}, timeout=300)
    assert job["status"] == "done", job
    text = job["result"]["meta"]["sidecarText"]
    assert "ARCHIVE" in text and "LEDGER" in text and "[" not in text, text


@pytest.mark.parametrize("form", ["signature", "text"])
def test_a_signed_scan_or_one_with_a_form_that_has_a_typed_line_is_read(worker, tmp_path, form):
    require_binaries("tesseract")
    src = made_pdf(tmp_path / "in.pdf", [("ARCHIVE", STAMP)], form=form)
    before = src.read_bytes()
    job = worker.run("pdf.ocr", str(src), str(tmp_path / "out" / "ocr.pdf"), {}, timeout=300)
    assert job["status"] == "done", job
    assert "ARCHIVE" in job["result"]["meta"]["sidecarText"]
    assert src.read_bytes() == before
    assert sorted(f.name for f in (tmp_path / "out").iterdir()) == ["ocr.pdf", "ocr.pdf.txt"]


def test_typed_text_is_kept_and_a_refused_form_is_taken_off_a_copy(worker, tmp_path, monkeypatch):
    src = made_pdf(tmp_path / "in.pdf", [("ARCHIVE", STAMP)])
    calls = stand_in(monkeypatch, tmp_path, {"exit": 0, "text": "read"})
    assert worker.run("pdf.ocr", str(src), str(tmp_path / "a.pdf"))["result"]["meta"]["sidecarText"] == "read"
    assert len(calls()) == 1 and "--redo-ocr" in calls()[0] and "--skip-text" not in calls()[0]

    Path(f"{os.environ['FAKE_OCR_ANSWERS']}.calls").unlink()
    Path(os.environ["FAKE_OCR_ANSWERS"]).write_text(json.dumps([REFUSES_FORM, {"exit": 0, "text": "read without the form"}]))
    assert worker.run("pdf.ocr", str(src), str(tmp_path / "b.pdf"))["result"]["meta"]["sidecarText"] == "read without the form"
    first, second = calls()
    assert first[-2] == str(src) and second[-2] != str(src) and ".work-" in second[-2]
    assert first[:-2] == second[:-2] and "--redo-ocr" in second and first[-1] == second[-1]

    # Refused all the same: it fails, and no empty text is stored.
    Path(os.environ["FAKE_OCR_ANSWERS"]).write_text(json.dumps([REFUSES_FORM]))
    assert worker.run("pdf.ocr", str(src), str(tmp_path / "c.pdf"))["error"]["code"] == "OCR_FAILED"


@pytest.mark.parametrize("said, stored", [
    ("[OCR skipped on page(s) 1]\fThe scan\n\f[OCR skipped on page(s) 3-5]", "\fThe scan\n\f\f\f"),
    ("[OCR skipped on page(s) 1-3]", "\f\f"),
    ("one\n\f[skipped page]\fthree\n", "one\n\f\fthree\n"),
    # A page's own words, though they look like the remarks, stay.
    ("one\n\fThe manual says:\n[OCR skipped on page(s) 2]\nand goes on\n", "one\n\fThe manual says:\n[OCR skipped on page(s) 2]\nand goes on\n"),
    ("[skipped page]\n\f[OCR skipped on page(s) 9]", "[skipped page]\n\f[OCR skipped on page(s) 9]"),
])
def test_the_programs_remarks_are_taken_out_and_a_pages_own_words_never(worker, tmp_path, monkeypatch, said, stored):
    src = made_pdf(tmp_path / "in.pdf", [("ARCHIVE", None)])
    stand_in(monkeypatch, tmp_path, {"exit": 0, "text": said})
    job = worker.run("pdf.ocr", str(src), str(tmp_path / "ocr.pdf"))
    assert job["result"]["meta"]["sidecarText"] == stored
    # `newline=""`: the bytes as stored.
    with open(tmp_path / "ocr.pdf.txt", encoding="utf-8", newline="") as f:
        assert f.read() == stored


def test_a_digitally_signed_scan_is_read_and_stays_as_it_was(worker, tmp_path):
    """The signature would not hold for the changed copy; only the text of that copy is kept, never the copy itself."""
    require_binaries("tesseract")
    src = made_pdf(tmp_path / "in.pdf", [("ARCHIVE", None)], form="signature")
    before = src.read_bytes()
    job = worker.run("pdf.ocr", str(src), str(tmp_path / "ocr.pdf"), {}, timeout=300)
    assert job["status"] == "done", job
    assert "ARCHIVE" in job["result"]["meta"]["sidecarText"]
    assert src.read_bytes() == before


def test_the_program_is_told_that_a_signature_need_not_hold(worker, tmp_path, monkeypatch):
    src = made_pdf(tmp_path / "in.pdf", [("ARCHIVE", STAMP)])
    calls = stand_in(monkeypatch, tmp_path, REFUSES_FORM, {"exit": 0, "text": "read"})
    assert worker.run("pdf.ocr", str(src), str(tmp_path / "ocr.pdf"))["status"] == "done"
    assert ["--invalidate-digital-signatures" in c for c in calls()] == [True, True]


LANGUAGE_MISSING = {"exit": 3, "stderr": "OCR engine does not have language data for the following requested languages: \neng\n"}


def test_missing_language_data_is_not_called_a_missing_program(worker, tmp_path, monkeypatch):
    """Exit code 3 of the program stands for several cases: what is there tells them apart."""
    src = made_pdf(tmp_path / "in.pdf", [("ARCHIVE", None)])
    calls = stand_in(monkeypatch, tmp_path, LANGUAGE_MISSING)
    monkeypatch.setenv("FAKE_TESSERACT_LANGS", "osd")
    error = worker.run("pdf.ocr", str(src), str(tmp_path / "a.pdf"))["error"]
    assert (error["code"], error["message"]) == ("MISSING_DEPENDENCY", "OCR configuration error (missing language data?)")
    assert "language data" in error["detail"]
    assert len(calls()) == 1

    # Tesseract and its data are there, and the program still ends with 3 (a tesseract too old for it).
    monkeypatch.setenv("FAKE_TESSERACT_LANGS", "eng osd")
    Path(os.environ["FAKE_OCR_ANSWERS"]).write_text(json.dumps([{"exit": 3, "stderr": "tesseract 3.04 is too old"}]))
    error = worker.run("pdf.ocr", str(src), str(tmp_path / "b.pdf"))["error"]
    assert (error["code"], error["message"]) == ("MISSING_DEPENDENCY", "OCR failed")

    # It does not run at all.
    (tmp_path / "bin" / "tesseract").write_text("#!/bin/sh\nexit 1\n")
    error = worker.run("pdf.ocr", str(src), str(tmp_path / "c.pdf"))["error"]
    assert (error["code"], error["message"]) == ("MISSING_DEPENDENCY", "a program OCR needs (tesseract) was not found")


def test_the_real_program_without_its_language_data(worker, tmp_path, monkeypatch):
    require_binaries("tesseract")
    empty = tmp_path / "tessdata"
    empty.mkdir()
    monkeypatch.setenv("TESSDATA_PREFIX", str(empty))
    src = made_pdf(tmp_path / "in.pdf", [("ARCHIVE", None)])
    error = worker.run("pdf.ocr", str(src), str(tmp_path / "ocr.pdf"))["error"]
    assert (error["code"], error["message"]) == ("MISSING_DEPENDENCY", "OCR configuration error (missing language data?)")


def test_a_password_and_a_broken_file_are_told_apart_from_a_failed_run(worker, tmp_path):
    require_binaries("tesseract")
    import pikepdf

    src = made_pdf(tmp_path / "in.pdf", [("ARCHIVE", None)])
    locked = tmp_path / "locked.pdf"
    with pikepdf.open(src) as pdf:
        pdf.save(locked, encryption=pikepdf.Encryption(owner="owner-secret", user="reader", R=6))
    assert worker.run("pdf.ocr", str(locked), str(tmp_path / "a.pdf"))["error"]["code"] == "ENCRYPTED_PDF"
    # Cut off in the middle, as a broken download is: the program opens it and fails later, with an exit code for anything.
    half = tmp_path / "half.pdf"
    half.write_bytes(src.read_bytes()[: src.stat().st_size // 2])
    error = worker.run("pdf.ocr", str(half), str(tmp_path / "b.pdf"))["error"]
    assert (error["code"], error["message"]) == ("UNSUPPORTED_INPUT", "the input is not a readable PDF")


def test_a_failed_run_on_a_good_file_stays_a_failed_run(worker, tmp_path, monkeypatch):
    src = made_pdf(tmp_path / "in.pdf", [("ARCHIVE", None)])
    stand_in(monkeypatch, tmp_path, {"exit": 15, "stderr": "out of memory"})
    error = worker.run("pdf.ocr", str(src), str(tmp_path / "ocr.pdf"))["error"]
    assert (error["code"], error["message"]) == ("OCR_FAILED", "OCR failed")


# ---------- FR-1059: which pages are read, and which failures may pass ----------


def _unseen(path: Path, how: str) -> Path:
    """Two scans that a recognition has read already: the words unseen over the picture, or beneath it."""
    import pikepdf

    made_pdf(path, [("ARCHIVE", "x"), ("LEDGER", "x")])
    with pikepdf.open(path, allow_overwriting_input=True) as pdf:
        for page in pdf.pages:
            words = f"BT /F1 20 Tf {how if how != 'beneath' else 0} Tr 60 500 Td (Letters) Tj ET\n".encode()
            picture = b"q 612 0 0 792 0 0 cm /Im Do Q\n"
            page.Contents = pdf.make_stream(words + picture if how == "beneath" else picture + words)
        pdf.save(path)
    return path


def _way(call: list[str]) -> list[str]:
    """The first words of a call, which say how and on what pages the program works."""
    return call[: call.index("--output-type")]


TYPED = (None, "A typed page")
PROSE = (None, "The archive of the town council was opened to readers in 1921. " * 5)


@pytest.mark.parametrize("pages, way", [
    # The old way reads every page without text and passes over the typed ones.
    ([TYPED, ("ARCHIVE", None), TYPED], ["--skip-text"]),
    ([TYPED, (None, None)], ["--skip-text"]),
    # A picture under a page of prose (a paper's texture) is no scan.
    ([("ARCHIVE", PROSE[1])], ["--skip-text"]),
    # A scan with a typed line on it needs the other way: for it and the pages without text, not for the typed ones.
    ([("ARCHIVE", STAMP), ("LEDGER", STAMP)], ["--redo-ocr"]),
    ([PROSE, TYPED, ("ARCHIVE", STAMP), ("LEDGER", None), TYPED, ("ARCHIVE", None), PROSE], ["--redo-ocr", "--pages", "3-4,6"]),
])
def test_only_the_pages_that_need_it_are_read(worker, tmp_path, monkeypatch, pages, way):
    src = made_pdf(tmp_path / "in.pdf", pages)
    calls = stand_in(monkeypatch, tmp_path, {"exit": 0, "text": "read"})
    assert worker.run("pdf.ocr", str(src), str(tmp_path / "ocr.pdf"))["status"] == "done"
    assert [_way(c) for c in calls()] == [way]


@pytest.mark.parametrize("how", ["3", "7", "beneath"])
def test_scans_read_before_are_not_read_again(worker, tmp_path, monkeypatch, how):
    src = _unseen(tmp_path / "in.pdf", how)
    calls = stand_in(monkeypatch, tmp_path, {"exit": 0, "text": "read"})
    assert worker.run("pdf.ocr", str(src), str(tmp_path / "ocr.pdf"))["status"] == "done"
    assert [_way(c) for c in calls()] == [["--skip-text"]]


def test_a_typed_line_above_the_scan_does_not_count_as_words_beneath_it(worker, tmp_path, monkeypatch):
    """The line is written first; the scan lies in a form (another program's page put in whole) with a matrix of its own."""
    import pikepdf
    from pikepdf import Array, Dictionary, Name

    src = made_pdf(tmp_path / "in.pdf", [("ARCHIVE", STAMP)])
    with pikepdf.open(src, allow_overwriting_input=True) as pdf:
        page = pdf.pages[0]
        page.Resources.XObject.Fm = pdf.make_stream(b"q 100 0 0 100 0 0 cm /Im Do Q", Type=Name.XObject, Subtype=Name.Form, BBox=Array([0, 0, 100, 100]), Matrix=Array([5.4, 0, 0, 7, 36, 40]), Resources=Dictionary(XObject=Dictionary(Im=page.Resources.XObject.Im)))
        page.Contents = pdf.make_stream(b"BT /F1 14 Tf 1 0 0 1 50 780 Tm (Annex 2: letter of 3 May 1921) Tj ET /Fm Do")
        pdf.save(src)
    calls = stand_in(monkeypatch, tmp_path, {"exit": 0, "text": "read"})
    assert worker.run("pdf.ocr", str(src), str(tmp_path / "ocr.pdf"))["status"] == "done"
    assert [_way(c) for c in calls()] == [["--redo-ocr"]]


def test_chosen_pages_keep_their_numbers_with_the_real_program(worker, tmp_path):
    require_binaries("tesseract")
    src = made_pdf(tmp_path / "in.pdf", [TYPED, ("ARCHIVE", STAMP), TYPED, TYPED, ("LEDGER", None), TYPED])
    job = worker.run("pdf.ocr", str(src), str(tmp_path / "ocr.pdf"), {}, timeout=300)
    assert job["status"] == "done", job
    pages = job["result"]["meta"]["sidecarText"].split("\f")
    assert "ARCHIVE" in pages[1] and "LEDGER" in pages[4], pages
    assert [bool(p) for p in pages] == [False, True, False, False, True, False]


@pytest.mark.parametrize("failure", [{"exit": 15, "stderr": "busy"}, {"exit": 7}, {"exit": 2, "stderr": "InputFileError: [Errno 28] No space left on device"}])
def test_a_failure_that_may_pass_does_not_end_as_a_text_without_words(worker, tmp_path, monkeypatch, failure):
    """Read in the old way, scans with a typed line give an empty text, which would be stored for good."""
    src = made_pdf(tmp_path / "in.pdf", [("ARCHIVE", STAMP), ("LEDGER", STAMP)])
    calls = stand_in(monkeypatch, tmp_path, failure, {"exit": 0, "text": "[OCR skipped on page(s) 1-2]"})
    job = worker.run("pdf.ocr", str(src), str(tmp_path / "ocr.pdf"))
    assert job["status"] == "failed" and job["error"]["code"] == "OCR_FAILED", job
    assert len(calls()) == 1


def test_a_full_disk_is_not_called_a_broken_file(worker, tmp_path, monkeypatch):
    """The program ends with 2 for whatever stops it while it copies the file, and for a file it cannot read."""
    src = made_pdf(tmp_path / "in.pdf", [("ARCHIVE", None)])
    stand_in(monkeypatch, tmp_path, {"exit": 2, "stderr": "InputFileError: [Errno 28] No space left on device: 'x'"})
    error = worker.run("pdf.ocr", str(src), str(tmp_path / "a.pdf"))["error"]
    assert (error["code"], error["message"]) == ("OCR_FAILED", "OCR failed")
    Path(os.environ["FAKE_OCR_ANSWERS"]).write_text(json.dumps([{"exit": 2, "stderr": "This PDF contains dynamic XFA forms created by Adobe LiveCycle Designer"}]))
    assert worker.run("pdf.ocr", str(src), str(tmp_path / "b.pdf"))["error"]["code"] == "UNSUPPORTED_INPUT"


def test_a_read_error_while_the_file_is_looked_at_does_not_make_it_a_broken_one(worker, tmp_path, monkeypatch):
    import errno

    import pikepdf

    src = made_pdf(tmp_path / "in.pdf", [("ARCHIVE", None)])
    stand_in(monkeypatch, tmp_path, {"exit": 15})

    def fails(*_a, **_k):
        raise OSError(errno.EIO, "Input/output error")

    monkeypatch.setattr(pikepdf, "open", fails)
    assert worker.run("pdf.ocr", str(src), str(tmp_path / "ocr.pdf"))["error"]["code"] == "OCR_FAILED"


def test_a_file_with_a_damaged_page_is_refused_at_once_by_the_real_program(worker, tmp_path):
    require_binaries("tesseract")
    import pikepdf

    src = made_pdf(tmp_path / "in.pdf", [("ARCHIVE", None), ("LEDGER", None)])
    with pikepdf.open(src, allow_overwriting_input=True) as pdf:
        pdf.pages[1].Contents = pdf.make_stream(b"garbage", Filter=pikepdf.Name.FlateDecode)
        pdf.save(src)
    error = worker.run("pdf.ocr", str(src), str(tmp_path / "ocr.pdf"))["error"]
    assert (error["code"], error["message"]) == ("UNSUPPORTED_INPUT", "the input is not a readable PDF")


def test_a_password_is_not_tried_a_second_way(worker, tmp_path, monkeypatch):
    src = made_pdf(tmp_path / "in.pdf", [("ARCHIVE", STAMP)])
    calls = stand_in(monkeypatch, tmp_path, {"exit": 8}, {"exit": 0, "text": "read"})
    assert worker.run("pdf.ocr", str(src), str(tmp_path / "ocr.pdf"))["error"]["code"] == "ENCRYPTED_PDF"
    assert len(calls()) == 1


@pytest.mark.parametrize("exit_code", [3, 7])
def test_a_tesseract_that_answers_too_slowly_is_not_called_missing(worker, tmp_path, monkeypatch, exit_code):
    from ao_worker import tools

    src = made_pdf(tmp_path / "in.pdf", [("ARCHIVE", None)])
    stand_in(monkeypatch, tmp_path, {"exit": exit_code})
    (tmp_path / "bin" / "tesseract").write_text("#!/bin/sh\nexec sleep 20\n")
    monkeypatch.setattr(tools, "CHECK_TIMEOUT_SEC", 0.5)
    assert worker.run("pdf.ocr", str(src), str(tmp_path / "ocr.pdf"))["error"]["code"] == "OCR_FAILED"


def test_missing_language_data_is_looked_for_in_the_apps_own_folder(worker, worker_env, tmp_path, monkeypatch):
    from ao_worker import toolpins, tools

    src = made_pdf(tmp_path / "in.pdf", [("ARCHIVE", None)])
    stand_in(monkeypatch, tmp_path, {"exit": 7})
    for cid in ("tesseract", "tessdata"):
        folder = worker_env["tools"] / toolpins.COMPONENTS[cid].folder
        (folder / "bin").mkdir(parents=True)
        (folder / tools.MARKER).write_text("{}")
    own = worker_env["tools"] / toolpins.COMPONENTS["tesseract"].folder / "bin" / "tesseract"
    # As the real one: the languages of the folder it is told to use, else those of its own.
    own.write_text("#!/bin/sh\necho 'List:'\nif [ -n \"$TESSDATA_PREFIX\" ]; then ls \"$TESSDATA_PREFIX\" | sed -n 's/.traineddata$//p'; else echo eng; fi\n")
    own.chmod(0o755)
    error = worker.run("pdf.ocr", str(src), str(tmp_path / "ocr.pdf"))["error"]
    assert (error["code"], error["message"]) == ("MISSING_DEPENDENCY", "OCR configuration error (missing language data?)")


# ---------- FR-1059: what counts as words on a page, here as in the library ----------

SCAN = b"q 612 0 0 792 0 0 cm /Im Do Q\n"
BELOW = b"q 612 0 0 760 0 0 cm /Im Do Q\n"  # leaves room for a heading above it


def drawn(path: Path, *contents: bytes, fonts: dict | None = None) -> Path:
    """A page for each content: /Im is a scan (ARCHIVE, LEDGER, ...), /F1 Helvetica; `fonts` adds others."""
    import pikepdf

    made_pdf(path, [(w, None) for w in ("ARCHIVE", "LEDGER", "MINUTES")[: len(contents)]])
    with pikepdf.open(path, allow_overwriting_input=True) as pdf:
        for page, content in zip(pdf.pages, contents):
            page.Contents = pdf.make_stream(content)
            for name, make in (fonts or {}).items():
                page.Resources.Font[f"/{name}"] = make(pdf)
        pdf.save(path)
    return path


def two_bytes(to_unicode: bytes | None = None, ordering: str = "Identity", encoding: str = "/Identity-H"):
    """A font whose letters are numbered in two bytes, as browsers and word processors embed them."""
    def make(pdf):
        from pikepdf import Array, Dictionary, Name, String

        inner = Dictionary(Type=Name.Font, Subtype=Name.CIDFontType2, BaseFont=Name("/ABCDEF+X"), DW=600, CIDSystemInfo=Dictionary(Registry=String("Adobe"), Ordering=String(ordering), Supplement=0))
        font = Dictionary(Type=Name.Font, Subtype=Name.Type0, BaseFont=Name("/ABCDEF+X"), Encoding=Name(encoding), DescendantFonts=Array([pdf.make_indirect(inner)]))
        if to_unicode:
            font.ToUnicode = pdf.make_stream(b"1 begincodespacerange <0000> <FFFF> endcodespacerange\n" + to_unicode)
        return pdf.make_indirect(font)
    return make


def renamed(pdf):
    """A font of one byte for each letter, whose space has the number 1, and whose number 32 is a letter."""
    from pikepdf import Array, Dictionary, Name

    return Dictionary(Type=Name.Font, Subtype=Name.Type1, BaseFont=Name.Helvetica, Encoding=Dictionary(Type=Name.Encoding, Differences=Array([1, Name.space, 32, Name.A])))


def one_byte(encoding: str | None = None, **parts):
    """A font of one byte for each letter, with a named encoding or one of its own."""
    def make(pdf):
        from pikepdf import Array, Dictionary, Name

        own = {k: Array([Name(x) if isinstance(x, str) else x for x in v]) if k == "Differences" else Name(v) for k, v in parts.items()}
        return Dictionary(Type=Name.Font, Subtype=Name.Type1, BaseFont=Name.Helvetica, Encoding=Name(encoding) if encoding else Dictionary(Type=Name.Encoding, **own))
    return make


HEADING = b"BT /F1 14 Tf 50 775 Td (Annex 2: letter of 3 May 1921) Tj ET\n"
SPACE = b"1 beginbfchar <0003> <0020> endbfchar"


def way_for(worker, monkeypatch, tmp_path, src: Path) -> list[str]:
    calls = stand_in(monkeypatch, tmp_path, {"exit": 0, "text": "read"})
    assert worker.run("pdf.ocr", str(src), str(tmp_path / "ocr.pdf"))["status"] == "done"
    assert len(calls()) == 1
    return _way(calls()[0])


@pytest.mark.parametrize("empty", [b"( ) Tj", b"() Tj", b"[( ) -200 ()] TJ"])
def test_scans_with_an_empty_piece_of_text_are_read_around_it(worker, tmp_path, monkeypatch, empty):
    """The program passes over a page with any text at all, even a lone space, when it is told to pass over text."""
    piece = b"BT /F1 11 Tf 72 700 Td " + empty + b" ET\n"
    assert way_for(worker, monkeypatch, tmp_path, drawn(tmp_path / "in.pdf", piece + SCAN, SCAN + piece)) == ["--redo-ocr"]


def test_scans_with_a_lone_space_are_read_by_the_real_program(worker, tmp_path):
    require_binaries("tesseract")
    src = drawn(tmp_path / "in.pdf", b"BT /F1 11 Tf 72 700 Td ( ) Tj ET\n" + SCAN, SCAN + b"BT /F1 11 Tf 72 700 Td () Tj ET\n")
    job = worker.run("pdf.ocr", str(src), str(tmp_path / "ocr.pdf"), {}, timeout=300)
    assert job["status"] == "done", job
    pages = job["result"]["meta"]["sidecarText"].split("\f")
    assert len(pages) == 2 and "ARCHIVE" in pages[0] and "LEDGER" in pages[1], pages


@pytest.mark.parametrize("font, space", [
    (None, b"( )"),
    (two_bytes(SPACE), b"<0003>"),
    (two_bytes(b"1 beginbfrange <0001> <0060> <001E> endbfrange"), b"<00030003>"),
    (two_bytes(b"1 beginbfrange <0003> <0004> [<00A0> <0041>] endbfrange"), b"<0003>"),
    (two_bytes(ordering="Japan1"), b"<0001>"),
    (two_bytes(ordering="Japan1", encoding="/UniJIS-UCS2-H"), b"<00203000>"),
    (renamed, b"<01>"),
    # Two names after one number: the second has the next number.
    (one_byte(Differences=[1, "/A", "/space"]), b"<02>"),
    # Fonts that keep no list of their letters.
    *((one_byte("/WinAnsiEncoding"), b) for b in (b"<A0>", b"<0D>", b"<0A>", b"<09>")),
    (one_byte("/MacRomanEncoding"), b"<CA>"),
    (one_byte(BaseEncoding="/MacRomanEncoding", Differences=[1, "/A"]), b"<CA>"),
    (two_bytes(ordering="Japan1", encoding="/90ms-RKSJ-H"), b"<8140>"),
    (two_bytes(ordering="GB1", encoding="/GBK-EUC-H"), b"<A1A1>"),
    (two_bytes(ordering="CNS1", encoding="/ETen-B5-H"), b"<A140>"),
    (two_bytes(ordering="Japan1"), b"<0279>"),
])
def test_a_space_beneath_a_scan_is_not_a_word_read_before(worker, tmp_path, monkeypatch, font, space):
    piece = (b"BT /F2 11 Tf" if font else b"BT /F1 11 Tf") + b" 60 500 Td " + (space + b" Tj ") * 5 + b"ET\n"
    src = drawn(tmp_path / "in.pdf", HEADING + piece + BELOW, fonts={"F2": font} if font else None)
    assert way_for(worker, monkeypatch, tmp_path, src) == ["--redo-ocr"]


@pytest.mark.parametrize("font, letter", [
    (two_bytes(SPACE), b"<0004>"),
    # Without a list of its letters, and with one that cannot be read: a word stays a word.
    (two_bytes(), b"<0003>"),
    (two_bytes(b"1 beginbfchar <0003> <ZZ> endbfchar"), b"<0004>"),
    (renamed, b"( )"),
    (one_byte("/MacRomanEncoding"), b"<A0>"),
])
def test_a_letter_beneath_a_scan_is_a_word_read_before(worker, tmp_path, monkeypatch, font, letter):
    src = drawn(tmp_path / "in.pdf", HEADING + b"BT /F2 11 Tf 60 500 Td " + (letter + b" Tj ") * 5 + b"ET\n" + BELOW, fonts={"F2": font})
    assert way_for(worker, monkeypatch, tmp_path, src) == ["--skip-text"]


@pytest.mark.parametrize("mode, letters, way", [(0, 3, "--redo-ocr"), (0, 4, "--skip-text"), (3, 3, "--redo-ocr"), (3, 4, "--skip-text")])
def test_a_few_unseen_letters_are_no_sign_of_an_earlier_recognition(worker, tmp_path, monkeypatch, mode, letters, way):
    """They may be blanks of a kind that is not known: read once more, the page keeps no empty text."""
    piece = b"BT /F1 11 Tf %d Tr 60 500 Td " % mode + b"(x) Tj " * letters + b"0 Tr ET\n"
    assert way_for(worker, monkeypatch, tmp_path, drawn(tmp_path / "in.pdf", HEADING + piece + BELOW)) == [way]


def test_scans_with_a_blank_of_another_kind_are_read_by_the_real_program(worker, tmp_path):
    require_binaries("tesseract")
    src = drawn(tmp_path / "in.pdf", b"BT /F2 11 Tf 60 500 Td <A0> Tj ET\n" + SCAN, fonts={"F2": one_byte("/WinAnsiEncoding")})
    job = worker.run("pdf.ocr", str(src), str(tmp_path / "ocr.pdf"), {}, timeout=300)
    assert job["status"] == "done" and "ARCHIVE" in job["result"]["meta"]["sidecarText"], job


def test_the_font_from_before_comes_back_with_the_rest(worker, tmp_path, monkeypatch):
    """Beneath the scan stands number 32: a space in Helvetica, a letter in the font that was used in between."""
    piece = b"BT /F1 11 Tf ET q BT /F2 11 Tf ET Q BT 60 500 Td " + b"( ) Tj " * 5 + b"ET\n"
    src = drawn(tmp_path / "in.pdf", HEADING + piece + BELOW, fonts={"F2": renamed})
    assert way_for(worker, monkeypatch, tmp_path, src) == ["--redo-ocr"]


def test_an_older_encoding_has_two_bytes_for_most_letters(worker, tmp_path, monkeypatch):
    note = b"BT /F2 5 Tf 50 14 Td <" + b"8AC0" * 150 + b"> Tj ET\n"
    src = drawn(tmp_path / "in.pdf", SCAN + note, fonts={"F2": two_bytes(ordering="Japan1", encoding="/90ms-RKSJ-H")})
    assert way_for(worker, monkeypatch, tmp_path, src) == ["--redo-ocr"]


def test_a_failures_detail_does_not_name_the_files_place(worker, tmp_path, monkeypatch):
    src = made_pdf(tmp_path / "in.pdf", [("ARCHIVE", None)])
    stand_in(monkeypatch, tmp_path, {"exit": 15, "stderr": f"{src}: busy"})
    assert worker.run("pdf.ocr", str(src), str(tmp_path / "ocr.pdf"))["error"]["detail"] == "<input>: busy"


@pytest.mark.parametrize("letters, spaces, way", [(150, 0, "--redo-ocr"), (180, 28, "--redo-ocr"), (220, 0, "--skip-text")])
def test_letters_of_two_bytes_count_once_and_their_spaces_do_not(worker, tmp_path, monkeypatch, letters, spaces, way):
    note = b"BT /F2 5 Tf 50 14 Td <" + b"0024" * letters + b"0003" * spaces + b"> Tj ET\n"
    src = drawn(tmp_path / "in.pdf", SCAN + note, fonts={"F2": two_bytes(SPACE)})
    assert way_for(worker, monkeypatch, tmp_path, src) == [way]


@pytest.mark.parametrize("moves", [b"50 700 Td 0 40 TD T* (Annex 2) Tj", b"50 700 Td -80 TL T* (Annex 2) Tj", b"50 700 Td -80 TL (Annex 2) '"])
def test_a_heading_is_found_where_the_moves_of_its_line_put_it(worker, tmp_path, monkeypatch, moves):
    """Each heading stands above the scan, and without any one of its moves it would stand beneath it."""
    src = drawn(tmp_path / "in.pdf", b"BT /F1 14 Tf " + moves + b" ET\n" + BELOW)
    assert way_for(worker, monkeypatch, tmp_path, src) == ["--redo-ocr"]


def test_a_scan_stored_within_the_page_is_a_picture_too(worker, tmp_path, monkeypatch):
    inline = b"q 612 0 0 792 0 0 cm BI /W 1 /H 1 /CS /G /BPC 8 ID \xff EI Q\n"
    src = drawn(tmp_path / "in.pdf", inline + b"BT /F1 9 Tf 50 14 Td (" + STAMP.encode() + b") Tj ET\n")
    assert way_for(worker, monkeypatch, tmp_path, src) == ["--redo-ocr"]


ODD = SCAN + b"BT 5 Td /F1 9 Tf 50 14 Td (Stamp 5) Tj ET\n"  # a move with one number of its two, which the programs pass over


@pytest.mark.parametrize("before, odd, way", [
    ((), ODD, ["--redo-ocr"]),
    ((), SCAN + b"BT 5 Td ET\n", ["--skip-text"]),
    ((HEADING, SCAN + HEADING), ODD, ["--redo-ocr", "--pages", "2-3"]),
])
def test_a_page_that_cannot_be_understood_is_left_to_the_program(worker, tmp_path, monkeypatch, before, odd, way):
    assert way_for(worker, monkeypatch, tmp_path, drawn(tmp_path / "in.pdf", *before, odd)) == way


def test_a_page_that_cannot_be_understood_is_read_by_the_real_program(worker, tmp_path):
    require_binaries("tesseract")
    job = worker.run("pdf.ocr", str(drawn(tmp_path / "in.pdf", ODD)), str(tmp_path / "ocr.pdf"), {}, timeout=300)
    assert job["status"] == "done" and "ARCHIVE" in job["result"]["meta"]["sidecarText"], job


@pytest.mark.parametrize("exit_code", [3, 7])
def test_a_tesseract_that_was_stopped_is_not_called_missing(worker, tmp_path, monkeypatch, exit_code):
    src = made_pdf(tmp_path / "in.pdf", [("ARCHIVE", None)])
    stand_in(monkeypatch, tmp_path, {"exit": exit_code})
    (tmp_path / "bin" / "tesseract").write_text("#!/bin/sh\nkill -9 $$\n")
    assert worker.run("pdf.ocr", str(src), str(tmp_path / "ocr.pdf"))["error"]["code"] == "OCR_FAILED"
