"""pdf.ocr: `ocrmypdf --skip-text --output-type pdf --sidecar <output>.txt`.

`--skip-text` passes over every page that has any text. Where a scan has a typed line on it (a library's stamp, a court's
header), the program is given the pages that need reading with `--redo-ocr`, which keeps a page's typed text and reads its
pictures (FR-1059, ocr_pages.py). It refuses that for a file with a form to fill in or a signature: then it is given a
copy without the form. Its remarks about pages it passed over ("[OCR skipped on page(s) 2-5]") are taken out of the text.

Needs tesseract: the app's own copy in the tools folder (its folder put first on the child's PATH,
TESSDATA_PREFIX set to the app's language data), else the system's; with neither the job fails with
TOOL_NOT_INSTALLED (tool `ocr`). Ghostscript is not needed (ocrmypdf 17 rasterises with pypdfium2).
"""
from __future__ import annotations

import os
import re
import subprocess
import sys
import tempfile
import warnings
from pathlib import Path

from .download import redact
from .jobs import Job, JobContext, JobError
from .ocr_pages import as_ranges, pages_to_redo

LANG_RE = re.compile(r"^[a-z]{3}(_[a-z]{3,4})?$")
DEFAULTS = {"languages": ["eng"]}

# ocrmypdf exit codes (ocrmypdf.ExitCode)
EXIT_CODES = {
    2: ("UNSUPPORTED_INPUT", "the input is not a readable PDF"),
    3: ("MISSING_DEPENDENCY", "a program OCR needs (tesseract) was not found"),
    4: ("OCR_FAILED", "the OCR output was invalid"),
    5: ("OCR_FAILED", "the output file could not be written"),
    6: ("UNSUPPORTED_INPUT", "the PDF already has text"),
    7: ("OCR_FAILED", "a helper program failed during OCR"),
    8: ("ENCRYPTED_PDF", "the PDF is password protected"),
    9: ("OCR_FAILED", "OCR configuration error (missing language data?)"),
}


def ocrmypdf_cmd() -> list[str]:
    """`python -m ocrmypdf` from the worker's environment, or `AO_OCRMYPDF_BIN` (tests, packaged builds)."""
    env = os.environ.get("AO_OCRMYPDF_BIN")
    return [env] if env else [sys.executable, "-m", "ocrmypdf"]


_SKIPPED = re.compile(r"\[OCR skipped on page\(s\) (\d+)(?:-(\d+))?\]")


def without_remarks(text: str) -> str:
    """The text without ocrmypdf's own remarks. Pages are parted by form feeds. A remark is all there is between two of
    them, and the first kind names the page it stands at: anything else is a page's own words, and stays. A page passed
    over is left empty, so that every page keeps its number."""
    out: list[str] = []
    for part in text.split("\f"):
        m = _SKIPPED.fullmatch(part)
        first = int(m[1]) if m else 0
        last = int(m[2] or m[1]) if m else 0
        if first == len(out) + 1 and first <= last < first + 100_000:
            out.extend([""] * (last - first + 1))
        else:
            # Tesseract ends a page it read with a new line; the remark has none.
            out.append("" if part == "[skipped page]" else part)
    return "\f".join(out)


def valid_languages(langs) -> bool:
    return isinstance(langs, list) and 0 < len(langs) <= 8 and all(isinstance(x, str) and LANG_RE.match(x) for x in langs)


def _missing(tesseract: str, languages: list[str], tessdata: str | None, said: tuple[str, str]) -> tuple[str, str]:
    """What is not there when ocrmypdf ends with 3, 7 or 9. It ends with 3 for a missing program, for missing language
    data and for a program too old for it alike, and with 7 where there is no language data at all: so look at what is
    there (FR-1059). `said`: what the exit code stands for otherwise."""
    from .tools import ask_langs

    try:
        langs = ask_langs(tesseract, tessdata)
    except (OSError, subprocess.TimeoutExpired):
        # It gave no answer just now (too slow, no memory): another attempt may go better.
        return "OCR_FAILED", said[1] if said != EXIT_CODES[3] else "OCR failed"
    if langs is None:
        return EXIT_CODES[3]
    if not set(languages) <= set(langs):
        return "MISSING_DEPENDENCY", EXIT_CODES[9][1]
    return ("MISSING_DEPENDENCY", "OCR failed") if said == EXIT_CODES[3] else said


def _readable(src: Path) -> bool:
    """Whether the file opens as a PDF with at least one page and its end. The program ends a file cut off in the middle
    with an exit code that stands for anything (FR-1059); such a file is mended on opening, but its trailer, whose /Size
    every PDF must have, is gone."""
    import pikepdf

    try:
        with pikepdf.open(src) as pdf:
            return len(pdf.pages) > 0 and "/Size" in pdf.trailer
    except (OSError, MemoryError):
        return True  # the disk or the memory failed, not the file
    except Exception:  # noqa: BLE001 - whatever pikepdf says of it, it cannot be read
        return False


def _refused_file(stderr: str) -> bool:
    """Whether exit code 2 stands for the file itself. The program also ends with 2 when the disk is full, or a file cannot
    be read just then, while it copies its input; then it names the system's error. It says only the error's name when the
    file is damaged, and names XFA forms, which it cannot read."""
    lines = stderr.strip().splitlines()
    return "XFA" in stderr or bool(lines) and lines[-1].strip() == "InputFileError"


def _without_form(src: Path, folder: Path) -> Path:
    """A copy of the file that has no form any more: the fields stay on its pages as they look."""
    import pikepdf

    copy = folder / "without-form.pdf"
    try:
        with pikepdf.open(src) as pdf:
            if "/AcroForm" in pdf.Root:
                del pdf.Root.AcroForm
            with warnings.catch_warnings():
                warnings.simplefilter("ignore")  # that the fields have no form any more
                pdf.save(copy)
    except (pikepdf.PikepdfError, OSError, RuntimeError):
        raise JobError("OCR_FAILED", "OCR failed") from None
    return copy


def run(job: Job, ctx: JobContext) -> dict:
    p = {**DEFAULTS, **job.params}
    src = Path(job.input)
    out = Path(job.output)
    if not src.is_file():
        raise JobError("INPUT_NOT_FOUND", "the input file does not exist")
    from .tools import managed_tessdata, not_installed, which

    tesseract = which("tesseract")
    if tesseract is None:
        raise not_installed("ocr")
    extra_env = {"PATH": os.pathsep.join([os.path.dirname(tesseract), os.environ.get("PATH", "")])}
    tessdata = managed_tessdata()
    if tessdata:
        extra_env["TESSDATA_PREFIX"] = tessdata
    sidecar = Path(str(out) + ".txt")
    out.parent.mkdir(parents=True, exist_ok=True)
    argv = lambda way, given: [  # noqa: E731
        *ocrmypdf_cmd(),
        *way, "--output-type", "pdf", "--sidecar", str(sidecar),
        # A signed scan is refused otherwise. The library keeps only the text and throws the changed PDF away: the stored
        # original, and its signature, stay as they are.
        "--invalidate-digital-signatures",
        "-l", "+".join(p["languages"]),
        "--jobs", str(max(1, (os.cpu_count() or 2) // 2)),
        "--quiet",
        str(given), str(out),
    ]
    ctx.progress(0.05)
    # ocrmypdf's (and tesseract's/ghostscript's) temporary copies of the input go to the job's
    # private workdir (TMPDIR), which is removed when the job ends, cancelled or not.
    # `--skip-text` is no way out when `--redo-ocr` fails: it could end well without having read the scans with a typed
    # line, and their empty text would be stored for good.
    redo = pages_to_redo(src, ctx.check_cancelled)
    way = ["--skip-text"] if redo is None else ["--redo-ocr", *(["--pages", as_ranges(redo[0])] if redo[1] else [])]

    def attempt(given: Path) -> tuple[int, str]:
        with tempfile.TemporaryFile(mode="w+", dir=ctx.workdir) as errf:
            proc = ctx.popen(argv(way, given), stdout=subprocess.DEVNULL, stderr=errf, text=True, extra_env=extra_env)
            rc = ctx.wait(proc)
            errf.seek(0)
            return rc, errf.read().replace(str(given), "<input>")

    rc, stderr = attempt(src)
    if redo is not None and rc == 2 and "user fillable form" in stderr:
        rc, stderr = attempt(_without_form(src, ctx.workdir))
    if rc != 0:
        code, message = EXIT_CODES.get(rc, ("OCR_FAILED", "OCR failed"))
        if rc in (3, 7, 9):
            code, message = _missing(tesseract, p["languages"], tessdata, (code, message))
        elif rc == 2 or code == "OCR_FAILED":
            broken = rc == 2 and _refused_file(stderr) or not _readable(src)
            code, message = EXIT_CODES[2] if broken else ("OCR_FAILED", message if rc != 2 else "OCR failed")
        detail = redact("\n".join(stderr.strip().splitlines()[-10:]))
        raise JobError(code, message, detail or None)
    text = ""
    if sidecar.exists():
        said = sidecar.read_bytes().decode("utf-8", errors="replace")
        text = without_remarks(said)
        if text != said:
            sidecar.write_bytes(text.encode("utf-8"))
    import pikepdf

    with pikepdf.open(out) as pdf:
        pages = len(pdf.pages)
    return {"output": str(out), "meta": {"sidecarText": text, "pages": pages}}
