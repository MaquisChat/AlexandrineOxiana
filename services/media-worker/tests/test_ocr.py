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


def test_a_scan_with_a_form_to_fill_in_is_read_as_before(worker, tmp_path):
    """The program refuses to read around typed text in such a file: it is asked again in the old way."""
    require_binaries("tesseract")
    src = made_pdf(tmp_path / "in.pdf", [("ARCHIVE", None), (None, "A typed page")], form="text")
    job = worker.run("pdf.ocr", str(src), str(tmp_path / "ocr.pdf"), {}, timeout=300)
    assert job["status"] == "done", job
    text = job["result"]["meta"]["sidecarText"]
    assert "ARCHIVE" in text and "[" not in text, text


def test_typed_text_is_kept_and_only_a_refusal_goes_back_to_passing_over_it(worker, tmp_path, monkeypatch):
    src = made_pdf(tmp_path / "in.pdf", [("ARCHIVE", None)])
    calls = stand_in(monkeypatch, tmp_path, {"exit": 0, "text": "read"})
    assert worker.run("pdf.ocr", str(src), str(tmp_path / "a.pdf"))["result"]["meta"]["sidecarText"] == "read"
    assert len(calls()) == 1 and "--redo-ocr" in calls()[0] and "--skip-text" not in calls()[0]

    Path(f"{os.environ['FAKE_OCR_ANSWERS']}.calls").unlink()
    Path(os.environ["FAKE_OCR_ANSWERS"]).write_text(json.dumps([REFUSES_FORM, {"exit": 0, "text": "read in the old way"}]))
    assert worker.run("pdf.ocr", str(src), str(tmp_path / "b.pdf"))["result"]["meta"]["sidecarText"] == "read in the old way"
    first, second = calls()
    assert "--skip-text" in second and "--redo-ocr" not in second
    assert [x for x in first if x != "--redo-ocr"] == [x for x in second if x != "--skip-text"]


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
    src = made_pdf(tmp_path / "in.pdf", [("ARCHIVE", None)])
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
