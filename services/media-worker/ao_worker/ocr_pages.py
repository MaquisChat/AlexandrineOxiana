"""Which pages of a PDF text recognition has to read although they have typed text (FR-1059).

`ocrmypdf --skip-text` reads only the pages without any text. A scan with a typed line on it (a library's stamp, a
court's header) needs `--redo-ocr`, which reads every page it is given, typed ones too, and takes about twenty times as
long for a typed document with one such page. So it is given only the pages that need it. The library asks the same of a
PDF before it queues it (packages/library/src/extract/pdf-scan.ts, where the numbers are explained).
"""
from __future__ import annotations

from collections.abc import Callable
from pathlib import Path

LITTLE_TEXT_CHARS = 200
COVERS_MOST = 0.6
# The page is measured in this many rows and columns.
GRID = 40
# Forms within forms, and the operators of one page, that are looked at.
MAX_DEPTH = 8
MAX_OPERATORS = 200_000

OPERATORS = "q Q cm Do BT Td TD TL Tm T* Tr Tf Tj TJ ' \" BI ID EI"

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


class _Page:
    def __init__(self, page):
        self.view = [float(v) for v in page.cropbox]
        self.cells: set[int] = set()
        self.chars = 0
        self.unseen = False  # text nobody sees: a recognition was here before
        self.places: list[tuple[float, float]] = []  # where text was written so far
        self.left = MAX_OPERATORS
        self._walk(page, page.resources, (1, 0, 0, 1, 0, 0), 0)

    def without_words(self) -> bool:
        return self.chars == 0

    def scan_with_a_line(self) -> bool:
        return 0 < self.chars < LITTLE_TEXT_CHARS and not self.unseen and len(self.cells) >= COVERS_MOST * GRID * GRID

    def _picture(self, m: Matrix) -> None:
        """A picture fills the square from 0,0 to 1,1, which `m` stretches to its place."""
        xs, ys = (m[4], m[4] + m[0], m[4] + m[2], m[4] + m[0] + m[2]), (m[5], m[5] + m[1], m[5] + m[3], m[5] + m[1] + m[3])
        x0, y0, x1, y1 = min(self.view[0::2]), min(self.view[1::2]), max(self.view[0::2]), max(self.view[1::2])
        cell = lambda v, lo, hi: min(GRID, max(0, round((v - lo) / (hi - lo) * GRID)))  # noqa: E731
        across = range(cell(min(xs), x0, x1), cell(max(xs), x0, x1))
        up = range(cell(min(ys), y0, y1), cell(max(ys), y0, y1))
        self.cells.update(y * GRID + x for x in across for y in up)
        if len(across) * len(up) >= COVERS_MOST * GRID * GRID and any(min(xs) <= x <= max(xs) and min(ys) <= y <= max(ys) for x, y in self.places):
            self.unseen = True

    def _walk(self, stream, resources, m: Matrix, depth: int) -> None:
        import pikepdf

        mode, two_bytes, saved = 0, False, []
        line: Matrix = (1, 0, 0, 1, 0, 0)
        leading = 0.0
        for ins in pikepdf.parse_content_stream(stream, OPERATORS):
            self.left -= 1
            if self.left < 0:
                return
            op, args = str(ins.operator), ins.operands
            if op == "q":
                saved.append((m, mode, two_bytes, leading))
            elif op == "Q":
                if saved:
                    m, mode, two_bytes, leading = saved.pop()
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
                font = resources.get("/Font", {}).get(str(args[0]))
                two_bytes = font is not None and font.get("/Subtype") == "/Type0"
            if op in ("T*", "'", '"'):
                line = _times(line, (1, 0, 0, 1, 0, -leading))
            if op in ("Tj", "TJ", "'", '"'):
                shown = args[0] if op == "TJ" else [args[-1]]
                letters = sum(len(bytes(s).replace(b" ", b"")) for s in shown if isinstance(s, pikepdf.String))
                if letters:
                    self.chars += letters // 2 if two_bytes and letters > 1 else letters
                    self.unseen = self.unseen or mode in (3, 7)
                    if self.chars < LITTLE_TEXT_CHARS:
                        self.places.append(_times(m, line)[4:])


def pages_to_redo(src: Path, check: Callable[[], None]) -> tuple[list[int], bool] | None:
    """The numbers of the pages (from 1) that `--redo-ocr` has to read: the scans with a typed line on them, and the pages
    without words, which `--skip-text` would read; and whether the document has others. None when no page is a scan with a typed line, and when the file cannot
    be looked at: then `--skip-text` does it all, and says what is wrong with the file."""
    import pikepdf

    needed: list[int] = []
    lines = False
    n = 0
    try:
        with pikepdf.open(src) as pdf:
            for n, page in enumerate(pdf.pages, 1):
                check()
                try:
                    looked = _Page(page)
                except (pikepdf.PikepdfError, ValueError, TypeError, KeyError, IndexError, AttributeError, ArithmeticError):
                    needed.append(n)  # not to be understood here: the program judges
                    continue
                if looked.scan_with_a_line():
                    lines = True
                    needed.append(n)
                elif looked.without_words():
                    needed.append(n)
    except (pikepdf.PikepdfError, OSError, ValueError, RuntimeError):
        return None
    return (needed, len(needed) < n) if lines else None


def as_ranges(pages: list[int]) -> str:
    """`--pages`: 1,3-5."""
    out: list[list[int]] = []
    for n in pages:
        if out and out[-1][1] == n - 1:
            out[-1][1] = n
        else:
            out.append([n, n])
    return ",".join(f"{a}-{b}" if b > a else str(a) for a, b in out)
