"""image.proxy: HEIC/HEIF, camera RAW, JPEG and PNG (and other Pillow formats) → JPEG proxy.

The proxy is oriented (EXIF orientation applied), at most `maxEdge` px on its long edge, and keeps
capture time and device EXIF. GPS follows `location` (see location.py).
"""
from __future__ import annotations

import math
import os
import threading
from contextlib import ExitStack
from pathlib import Path
from typing import Callable

from PIL import Image, UnidentifiedImageError

from .jobs import Job, JobContext, JobError
from .location import coarsen, decimal_to_dms, dms_to_decimal

RAW_EXTS = {".dng", ".cr2", ".cr3", ".nef", ".arw", ".raf", ".orf", ".rw2", ".pef"}
HEIF_EXTS = {".heic", ".heif", ".hif"}

IFD_EXIF = 0x8769
IFD_GPS = 0x8825
ORIENTATION = 0x0112
T = Image.Transpose
UPRIGHT = {2: T.FLIP_LEFT_RIGHT, 3: T.ROTATE_180, 4: T.FLIP_TOP_BOTTOM, 5: T.TRANSPOSE, 6: T.ROTATE_270, 7: T.TRANSVERSE, 8: T.ROTATE_90}

# Tags carried over: device and capture time only (no serial numbers, owner names or maker notes).
KEEP_IFD0 = (0x010F, 0x0110, 0x0131, 0x0132)  # Make, Model, Software, DateTime
KEEP_EXIF = (
    0x9003, 0x9004,  # DateTimeOriginal, DateTimeDigitized
    0x9010, 0x9011, 0x9012,  # OffsetTime, OffsetTimeOriginal, OffsetTimeDigitized
    0x9290, 0x9291, 0x9292,  # SubSecTime*
    0xA433, 0xA434,  # LensMake, LensModel
)

# The largest picture that is opened, in points (Pillow's own limit is 179 million): a phone's 200 megapixels and an A1
# page at 600 dpi (279 million) fit. Measured near this limit: 1.7 to 3.5 GB of memory by the kind of picture. A WebP
# needs up to 17 bytes a point (4.5 GB for the largest there is, 16383 x 16383 with transparency), so its limit is lower.
MAX_POINTS = 300_000_000
MAX_WEBP_POINTS = 180_000_000
Image.MAX_IMAGE_PIXELS = MAX_POINTS // 2  # Pillow refuses above twice this number, before it asks for any memory

# A larger picture than this is opened alone: two jobs run at once, and two at the limit need more than 8 GB together.
LARGE_POINTS = 50_000_000
_large = threading.Lock()

# What Pillow and its readers raise for a file that is no picture, is too large, is damaged or was cut off.
NOT_A_PICTURE = (UnidentifiedImageError, Image.DecompressionBombError, OSError, ValueError, EOFError, SyntaxError)

DEFAULTS = {"maxEdge": 2560, "quality": 85, "location": "keep"}

_heif_registered = False


def _register_heif() -> None:
    global _heif_registered
    if not _heif_registered:
        import pillow_heif

        pillow_heif.register_heif_opener()
        _heif_registered = True


def _grey_to_8_bits(img: Image.Image) -> Image.Image:
    """A grey picture of more than 8 bits in 8 bits; Pillow's own conversion cuts everything above 255 off to white.
    Whole numbers of 16 bits go from black to white over all their values. Numbers with a sign, of 32 bits or with a
    floating point have no fixed white: they go from the smallest to the largest value that the picture holds."""
    import numpy as np

    tags = getattr(img, "tag_v2", {})  # a TIFF's own description of its points
    # Pillow reads these as numbers with a sign: above half of their range they would come out below zero
    unsigned = img.format == "TIFF" and img.mode == "I" and tags.get(0x0102) == (32,) and tags.get(0x0153, (1,))[0] == 1
    if img.mode.startswith("I;16"):
        low, high = 0, 2 ** (tags.get(0x0102, (16,))[0]) - 1
    elif img.format == "PPM" and img.mode == "I":
        low, high = 0, 65535  # Pillow has scaled it to 16 bits
    else:
        low, high = None, None
    width, height = img.size

    def bands():  # a very large picture is never held a second time as a whole
        for y in range(0, height, 256):
            band = np.asarray(img.crop((0, y, width, min(y + 256, height))))
            yield y, band.astype(np.uint32) if unsigned else band

    if low is None:
        ends = [(band[ok].min(), band[ok].max()) for _, band in bands() if (ok := np.isfinite(band)).any()]
        low, high = (float(min(a for a, _ in ends)), float(max(b for _, b in ends))) if ends else (0.0, 0.0)
    span = high - low or 1.0
    grey = np.empty((height, width), dtype=np.uint8)
    for y, band in bands():
        share = (np.nan_to_num(band.astype(np.float64), nan=low, posinf=high, neginf=low) - low) / span
        grey[y : y + len(band)] = np.rint(share * 255)
    if tags.get(0x0106) == 0:  # white is zero: Pillow turns only pictures of 8 bits and less round
        np.subtract(255, grey, out=grey)
    return Image.fromarray(grey)


def _inner_part(exif: Image.Exif, tag: int) -> dict:
    """An inner part of the picture's details (EXIF, GPS); empty when it is missing or cannot be read. Pillow reads it
    from the file at the first call and remembers it, so that call must come while the file is open."""
    try:
        return dict(exif.get_ifd(tag))
    except Exception:  # a damaged part: Pillow raises many kinds of error, and the picture itself can still be good
        return {}


def _alone(size: tuple[int, int], ctx: JobContext, held: ExitStack) -> None:
    """Before a large picture is read into memory: waits until no other one is held. `held` lets go at the job's end."""
    if size[0] * size[1] <= LARGE_POINTS:
        return
    while not _large.acquire(timeout=0.2):
        ctx.check_cancelled()
    held.callback(_large.release)


def _may_pass(e: Exception) -> bool:
    """A failed read, or too little memory, says nothing about the picture, and another attempt may go well (FR-1059: the
    library makes none after UNSUPPORTED_INPUT). Pillow's own errors about a picture are OSErrors without a number."""
    return isinstance(e, MemoryError) or (isinstance(e, OSError) and e.errno is not None) or type(e).__name__ == "LibRawUnsufficientMemoryError"


def _open(path: Path, before_load: Callable[[tuple[int, int]], None]) -> tuple[Image.Image, Image.Exif, str]:
    """(RGB-ish image with orientation still unapplied, source EXIF with its inner parts read, source format)."""
    ext = path.suffix.lower()
    if ext in RAW_EXTS:
        import rawpy

        try:
            with rawpy.imread(str(path)) as raw:
                rgb = raw.postprocess(use_camera_wb=True, output_bps=8)
        except Exception as e:  # rawpy raises LibRawError subclasses and OSErrors
            if _may_pass(e):
                raise
            raise JobError("UNSUPPORTED_INPUT", "the input is not a readable camera raw file") from e
        img = Image.fromarray(rgb)
        exif = Image.Exif()
        try:  # DNG and most RAWs are TIFF-based: read their EXIF with Pillow when it can
            with Image.open(path) as tiff:
                exif = tiff.getexif()
                for part in (IFD_EXIF, IFD_GPS):
                    _inner_part(exif, part)
        except Exception:
            pass
        # rawpy already rotates the pixels by the raw orientation flag
        if ORIENTATION in exif:
            del exif[ORIENTATION]
        return img, exif, "RAW"
    _register_heif()
    try:
        img = Image.open(path)
        if img.format == "WEBP" and img.width * img.height > MAX_WEBP_POINTS:
            raise Image.DecompressionBombError("a WebP of this size needs too much memory")
        before_load(img.size)
        img.load()
    except NOT_A_PICTURE as e:
        if _may_pass(e):
            raise
        raise JobError("UNSUPPORTED_INPUT", "the input is not a supported image") from e
    exif = img.getexif()
    for part in (IFD_EXIF, IFD_GPS):
        _inner_part(exif, part)
    return img, exif, img.format or "UNKNOWN"


def _place_axis(dms, ref, letters: str, limit: int) -> float:
    """Latitude or longitude in degrees. ValueError unless it is what the standard says, in every part: three numbers
    and the letter of its side. Cameras without a place write 0/0 (Pillow: not a number), all of it or only the seconds."""
    if not isinstance(dms, tuple) or len(dms) != 3 or any(isinstance(x, (str, bytes)) for x in dms):
        raise ValueError("not three numbers")
    d, m, s = (float(x) for x in dms)
    if not all(map(math.isfinite, (d, m, s))) or d < 0 or not 0 <= m <= 60 or not 0 <= s <= 60:
        raise ValueError("not degrees, minutes and seconds")
    if not isinstance(ref, str) or ref.strip("\0 ").upper() not in tuple(letters):
        raise ValueError("no side")
    v = dms_to_decimal((d, m, s), ref.strip("\0 "))
    if abs(v) > limit:
        raise ValueError("outside the globe")
    return v


def _gps_out(src: dict, mode: str) -> dict | None:
    if mode == "strip" or not src:
        return None
    if mode == "keep":
        return dict(src)
    try:
        lat = _place_axis(src[2], src.get(1), "NS", 90)
        lon = _place_axis(src[4], src.get(3), "EW", 180)
    except (KeyError, TypeError, ValueError, ZeroDivisionError, OverflowError):
        return None  # cannot coarsen what cannot be read: drop it
    lat, lon = coarsen(lat), coarsen(lon)
    return {
        0: b"\x02\x02\x00\x00",  # GPSVersionID 2.2
        1: "S" if lat < 0 else "N",
        2: decimal_to_dms(lat),
        3: "W" if lon < 0 else "E",
        4: decimal_to_dms(lon),
    }


def build_exif(src: Image.Exif, mode: str) -> Image.Exif:
    out = Image.Exif()
    for tag in KEEP_IFD0:
        if tag in src:
            out[tag] = src[tag]
    src_exif = _inner_part(src, IFD_EXIF)
    dst_exif = {t: src_exif[t] for t in KEEP_EXIF if t in src_exif}
    if dst_exif:
        ifd = out.get_ifd(IFD_EXIF)
        ifd.update(dst_exif)
    gps = _gps_out(_inner_part(src, IFD_GPS), mode)
    if gps:
        out.get_ifd(IFD_GPS).update(gps)
        try:
            out.tobytes()
        except Exception:  # `keep`, and values that cannot be written (texts, numbers below zero): the copy goes without
            return build_exif(src, "strip")
    return out


def run(job: Job, ctx: JobContext) -> dict:
    with ExitStack() as held:
        return _make_copy(job, ctx, held)


def _make_copy(job: Job, ctx: JobContext, held: ExitStack) -> dict:
    p = {**DEFAULTS, **job.params}
    src = Path(job.input)
    out = Path(job.output)
    if not src.is_file():
        raise JobError("INPUT_NOT_FOUND", "the input file does not exist")
    img, exif, fmt = _open(src, lambda size: _alone(size, ctx, held))
    ctx.check_cancelled()
    ctx.progress(0.3)
    orig = img
    icc = img.info.get("icc_profile")
    try:
        if img.mode in ("I", "F") or img.mode.startswith("I;16"):
            img = _grey_to_8_bits(img)  # before it is turned: only the picture as opened knows its format and its white
        if fmt != "RAW":
            # Not ImageOps.exif_transpose: it writes all details anew, and stops at a place block it cannot write.
            turn = UPRIGHT.get(exif.get(ORIENTATION))
            if turn is not None:
                img = img.transpose(turn)
                orig.close()  # a very large picture is not held twice
                orig = img
        if img.mode in ("RGBA", "LA", "P"):
            if img.mode != "RGBA":
                img = img.convert("RGBA")
                orig.close()
                orig = img
            bg = Image.new("RGB", img.size, (255, 255, 255))
            bg.paste(img, mask=img.getchannel("A"))
            img = bg
        elif img.mode != "RGB":
            img = img.convert("RGB")
        edge = int(p["maxEdge"])
        if max(img.size) > edge:
            img.thumbnail((edge, edge), Image.Resampling.LANCZOS)
        ctx.check_cancelled()
        ctx.progress(0.7)
        new_exif = build_exif(exif, p["location"])
        out.parent.mkdir(parents=True, exist_ok=True)
        tmp = out.with_name(f".{out.name}.{os.getpid()}.part")
        try:
            extra = {"icc_profile": icc} if icc else {}
            # Pillow's JPEG writer falls back to `im.info` for comment, dpi, jfif, adobe, photoshop, xmp ...
            # (copied from the source by exif_transpose/convert). Empty it so that only the EXIF built above
            # and the colour profile passed here (kept on purpose, R379) reach the proxy.
            img.info.clear()
            img.save(tmp, "JPEG", quality=int(p["quality"]), exif=new_exif.tobytes(), optimize=True, **extra)
            os.replace(tmp, out)
        finally:
            tmp.unlink(missing_ok=True)
        width, height = img.size
    finally:
        img.close()
        orig.close()
    return {
        "output": str(out),
        "meta": {"width": width, "height": height, "sourceFormat": fmt, "location": p["location"]},
    }
