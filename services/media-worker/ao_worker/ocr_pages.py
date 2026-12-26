"""Which pages of a PDF text recognition has to read although they have typed text (FR-1059).

`ocrmypdf --skip-text` reads only the pages without any text; a lone space, and even an empty piece of text, is text to
it. A scan with a typed line on it (a library's stamp, a court's header), or with such a space, needs `--redo-ocr`, which reads every page it is given, typed ones too, and takes about twenty times as
long for a typed document with one such page. So it is given only the pages that need it. The library asks the same of a
PDF before it queues it (packages/library/src/extract/pdf-scan.ts, where the numbers are explained).
"""
from __future__ import annotations

import re
from collections.abc import Callable
from pathlib import Path

LITTLE_TEXT_CHARS = 200
COVERS_MOST = 0.6
# Fewer unseen letters than this are no sign of an earlier recognition: they may be blanks of a kind not known here. The
# page is then read once more, which costs seconds; taken for one read before, it would keep an empty text for good.
FEW_LETTERS = 4
# The page is measured in this many rows and columns.
GRID = 40
# Forms within forms, and the operators of one page, that are looked at.
MAX_DEPTH = 8
MAX_OPERATORS = 200_000

OPERATORS = "q Q cm Do BT Td TD TL Tm T* Tr Tf Tj TJ ' \" BI ID EI"

# The spaces as text.
SPACES = "\t\n\r \xa0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"

# The blanks of the fonts of one byte that keep no list of their letters (0xA0 is one in Windows' letters, 0xCA in the
# Mac's), and the wide space of the older encodings of two bytes: Japanese (Shift-JIS), Chinese and Korean, Big5.
ONE_BYTE_BLANKS = {0x09, 0x0A, 0x0D, 0x20, 0xA0}
WIDE_BLANKS = (b"\x81\x40", b"\xa1\xa1", b"\xa1\x40")

Matrix = tuple[float, float, float, float, float, float]


def _times(m: Matrix, n: Matrix) -> Matrix:
    return (
        m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
        m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
        m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
    )


def _matrix(values) -> Matrix:
    a, b, c, d, e, f = (float(v) for v in values)
    return (a, b, c, d, e, f)


class _Font:
    """How many letters a font shows for a string: spaces are none, and many fonts give the space a number of their own."""

    def __init__(self, font):
        import pikepdf

        self.width, self.halved, self.spaces = 1, False, set(ONE_BYTE_BLANKS)
        if font is None:
            return
        try:
            self._look(font)
        except (pikepdf.PikepdfError, ValueError, TypeError, KeyError, IndexError, AttributeError, RuntimeError):
            pass  # what is known so far

    def _look(self, font) -> None:
        import pikepdf

        encoding = font.get("/Encoding")
        if font.get("/Subtype") == "/Type0":
            name = str(encoding) if isinstance(encoding, pikepdf.Name) else ""
            if not name or any(s in name for s in ("Identity", "UCS2", "UTF16")):
                self.width, self.spaces = 2, {0x20, 0xA0, 0x3000}
                # Adobe's own lists of Chinese, Japanese and Korean letters begin with the space.
                if "Identity" in name and str(font.DescendantFonts[0].CIDSystemInfo.Ordering) in ("Japan1", "GB1", "CNS1", "Korea1", "KR"):
                    self.spaces = {1, 633} if "Japan1" in str(font.DescendantFonts[0].CIDSystemInfo.Ordering) else {1}
            else:
                self.halved = True  # one or two bytes for a letter: most have two
        elif "MacRoman" in str(encoding.get("/BaseEncoding", "") if isinstance(encoding, pikepdf.Dictionary) else encoding):
            self.spaces = self.spaces - {0xA0} | {0xCA}
        if isinstance(encoding, pikepdf.Dictionary):
            code = 0
            for x in encoding.get("/Differences", []):
                if isinstance(x, pikepdf.Name):
                    self._shows(code, code, " " if str(x) in ("/space", "/nbspace", "/nonbreakingspace") else "x")
                    code += 1
                else:
                    code = int(x)
        letters = font.get("/ToUnicode")
        if isinstance(letters, pikepdf.Stream):
            self._to_unicode(letters.read_bytes())

    def _shows(self, first: int, last: int, text: str) -> None:
        """The numbers `first` to `last` stand for `text`, whose last letter goes up by one from each to the next."""
        self.spaces = {c for c in self.spaces if not first <= c <= last}
        if not text:
            self.spaces.update(range(first, min(last, first + 255) + 1))
        elif not text[:-1].strip():
            self.spaces.update(first + ord(s) - ord(text[-1]) for s in SPACES if 0 <= ord(s) - ord(text[-1]) <= last - first)

    def _to_unicode(self, cmap: bytes) -> None:
        def text(digits: bytes) -> str:
            raw = bytes.fromhex(digits.decode("ascii"))  # passes over white space
            return (raw if len(raw) % 2 == 0 else b"\0" + raw).decode("utf-16-be", "ignore")

        for kind, body in re.findall(rb"beginbf(char|range)(.*?)endbf", cmap, re.S):
            if kind == b"char":
                for code, to in re.findall(rb"<([^<>]*)>\s*<([^<>]*)>", body):
                    self._shows(int(code, 16), int(code, 16), text(to))
                continue
            for first, last, each, to in re.findall(rb"<([^<>]*)>\s*<([^<>]*)>\s*(?:\[([^\]]*)\]|<([^<>]*)>)", body):
                if each:
                    for n, one in enumerate(re.findall(rb"<([^<>]*)>", each), int(first, 16)):
                        self._shows(n, n, text(one))
                else:
                    self._shows(int(first, 16), int(last, 16), text(to))

    def letters(self, shown: bytes) -> int:
        if self.halved:
            for blank in WIDE_BLANKS:
                shown = shown.replace(blank, b"")
        w = self.width
        n = sum(int.from_bytes(shown[i : i + w]) not in self.spaces for i in range(0, len(shown), w))
        return n // 2 if self.halved and n > 1 else n


class _Page:
    def __init__(self, page, fonts: dict | None = None):
        self.fonts = {} if fonts is None else fonts  # those looked at so far, by their number in the file
        self.view = [float(v) for v in page.cropbox]
        self.cells: set[int] = set()
        self.chars = 0
        self.shows = False  # a piece of text, be it a space or empty: `--skip-text` passes over the page
        self.unseen = False  # text nobody sees: a recognition was here before
        self.invisible = 0  # letters written so
        self.places: list[tuple[float, float, int]] = []  # where text was written so far, and how many letters
        self.left = MAX_OPERATORS
        self._walk(page, page.resources, (1, 0, 0, 1, 0, 0), 0)

    def without_words(self) -> bool:
        return self.chars == 0

    def scan_with_a_line(self) -> bool:
        return 0 < self.chars < LITTLE_TEXT_CHARS and not self.unseen and len(self.cells) >= COVERS_MOST * GRID * GRID

    def _font(self, font) -> _Font:
        key = font.objgen if font is not None and font.is_indirect else None
        if key is None:
            return _Font(font)
        if key not in self.fonts:
            self.fonts[key] = _Font(font)
        return self.fonts[key]

    def _picture(self, m: Matrix) -> None:
        """A picture fills the square from 0,0 to 1,1, which `m` stretches to its place."""
        xs, ys = (m[4], m[4] + m[0], m[4] + m[2], m[4] + m[0] + m[2]), (m[5], m[5] + m[1], m[5] + m[3], m[5] + m[1] + m[3])
        x0, y0, x1, y1 = min(self.view[0::2]), min(self.view[1::2]), max(self.view[0::2]), max(self.view[1::2])
        cell = lambda v, lo, hi: min(GRID, max(0, round((v - lo) / (hi - lo) * GRID)))  # noqa: E731
        across = range(cell(min(xs), x0, x1), cell(max(xs), x0, x1))
        up = range(cell(min(ys), y0, y1), cell(max(ys), y0, y1))
        self.cells.update(y * GRID + x for x in across for y in up)
        if len(across) * len(up) >= COVERS_MOST * GRID * GRID:
            beneath = sum(n for x, y, n in self.places if min(xs) <= x <= max(xs) and min(ys) <= y <= max(ys))
            self.unseen = self.unseen or beneath >= FEW_LETTERS

    def _walk(self, stream, resources, m: Matrix, depth: int) -> None:
        import pikepdf

        mode, font, saved = 0, _Font(None), []
        line: Matrix = (1, 0, 0, 1, 0, 0)
        leading = 0.0
        for ins in pikepdf.parse_content_stream(stream, OPERATORS):
            self.left -= 1
            if self.left < 0:
                return
            op, args = str(ins.operator), ins.operands
            if op == "q":
                saved.append((m, mode, font, leading))
            elif op == "Q":
                if saved:
                    m, mode, font, leading = saved.pop()
            elif op == "cm":
                m = _times(m, _matrix(args))
            elif op == "INLINE IMAGE":
                self._picture(m)
            elif op == "Do":
                x = resources.get("/XObject", {}).get(str(args[0]))
                if x is None:
                    continue
                if x.get("/Subtype") == "/Image":
                    self._picture(m)
                elif x.get("/Subtype") == "/Form" and depth < MAX_DEPTH:
                    inner = _times(m, _matrix(x.Matrix)) if "/Matrix" in x else m
                    self._walk(x, x.get("/Resources", resources), inner, depth + 1)
            elif op == "BT":
                line = (1, 0, 0, 1, 0, 0)
            elif op == "Tm":
                line = _matrix(args)
            elif op in ("Td", "TD"):
                if op == "TD":
                    leading = -float(args[1])
                line = _times(line, (1, 0, 0, 1, float(args[0]), float(args[1])))
            elif op == "TL":
                leading = float(args[0])
            elif op == "Tr":
                mode = int(args[0])
            elif op == "Tf":
                font = self._font(resources.get("/Font", {}).get(str(args[0])))
            if op in ("T*", "'", '"'):
                line = _times(line, (1, 0, 0, 1, 0, -leading))
            if op in ("Tj", "TJ", "'", '"'):
                self.shows = True
                shown = args[0] if op == "TJ" else [args[-1]]
                letters = sum(font.letters(bytes(s)) for s in shown if isinstance(s, pikepdf.String))
                if letters:
                    self.chars += letters
                    if mode in (3, 7):
                        self.invisible += letters
                        self.unseen = self.unseen or self.invisible >= FEW_LETTERS
                    if self.chars < LITTLE_TEXT_CHARS:
                        self.places.append((*_times(m, line)[4:], letters))


def _shows_text(page) -> bool:
    """Whether a page not to be understood shows text all the same. A damaged one does not: `--skip-text` refuses it at once."""
    import pikepdf

    try:
        return len(pikepdf.parse_content_stream(page, "Tj TJ ' \"")) > 0
    except (pikepdf.PikepdfError, ValueError, TypeError):
        return False


def pages_to_redo(src: Path, check: Callable[[], None]) -> tuple[list[int], bool] | None:
    """The numbers of the pages (from 1) that `--redo-ocr` has to read: the scans with a typed line on them, the
    pages without words, and those not to be understood here; and whether the document has others. None when
    `--skip-text` reads all of these (they have no text whatever), and when the file cannot be looked at: then
    `--skip-text` does it all, and says what is wrong with the file."""
    import pikepdf

    needed: list[int] = []
    passed_over = False  # by `--skip-text`, a page that has to be read
    fonts: dict = {}
    n = 0
    try:
        with pikepdf.open(src) as pdf:
            for n, page in enumerate(pdf.pages, 1):
                check()
                try:
                    looked = _Page(page, fonts)
                except (pikepdf.PikepdfError, ValueError, TypeError, KeyError, IndexError, AttributeError, ArithmeticError):
                    needed.append(n)  # not to be understood here: the program judges
                    passed_over = passed_over or _shows_text(page)
                    continue
                if looked.scan_with_a_line():
                    passed_over = True
                    needed.append(n)
                elif looked.without_words():
                    passed_over = passed_over or looked.shows
                    needed.append(n)
    except (pikepdf.PikepdfError, OSError, ValueError, RuntimeError):
        return None
    return (needed, len(needed) < n) if passed_over else None


def as_ranges(pages: list[int]) -> str:
    """`--pages`: 1,3-5."""
    out: list[list[int]] = []
    for n in pages:
        if out and out[-1][1] == n - 1:
            out[-1][1] = n
        else:
            out.append([n, n])
    return ",".join(f"{a}-{b}" if b > a else str(a) for a, b in out)
