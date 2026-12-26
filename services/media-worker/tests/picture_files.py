"""Small picture files, written by the tests tag by tag: Pillow cannot write what some cameras, phones and scanners do.

`write_small_raw` makes a camera raw file laid out as phones and cameras lay theirs out (a DNG): the first part holds a
small preview and the camera's name, the raw points lie in a part of their own, the time of capture lies in the EXIF
part and the place in the GPS part. LibRaw develops it, and Pillow opens it as a TIFF. All of it is made here, nothing
is copied from a camera's file.
"""
from __future__ import annotations

import struct
from pathlib import Path

from PIL import Image

EXIF_PART = 0x8769
GPS_PART = 0x8825

BYTE, ASCII, SHORT, LONG, RATIONAL, SRATIONAL, DOUBLE = 1, 2, 3, 4, 5, 10, 12

RAW_SIZE = (64, 48)
RAW_PREVIEW_SIZE = (16, 12)
TAKEN = "2026:03:14 10:15:30"
LENS = "iPhone 15 Pro back camera 6.86mm f/1.78"

Tags = dict[int, tuple[int, object]]


def _pack(kind: int, values) -> tuple[bytes, int]:
    if kind == ASCII:
        raw = values.encode("latin-1") + b"\0"
        return raw, len(raw)
    if kind == BYTE:
        return bytes(values), len(values)
    if kind in (SHORT, LONG, DOUBLE):
        return struct.pack(f"<{len(values)}{ {SHORT: 'H', LONG: 'L', DOUBLE: 'd'}[kind] }", *values), len(values)
    # A number, or (numerator, denominator) as they are: 0/0 is what a camera without a place writes.
    pairs = [n for v in values for n in (v if isinstance(v, tuple) else (round(v * 10000), 10000))]
    return struct.pack(f"<{len(pairs)}{'L' if kind == RATIONAL else 'l'}", *pairs), len(values)


def tiff_part(tags: Tags, at: int) -> bytes:
    """One TIFF directory with its values behind it, for the file position `at`."""
    rows, tail = [], b""
    after = at + 2 + 12 * len(tags) + 4
    for tag, (kind, values) in sorted(tags.items()):
        raw, count = _pack(kind, values)
        if len(raw) <= 4:
            rows.append(struct.pack("<HHL", tag, kind, count) + raw.ljust(4, b"\0"))
        else:
            rows.append(struct.pack("<HHLL", tag, kind, count, after + len(tail)))
            tail += raw + b"\0" * (len(raw) % 2)
    return struct.pack("<H", len(tags)) + b"".join(rows) + struct.pack("<L", 0) + tail


def _lay_out(pieces: list[tuple[int, bytes]]) -> bytes:
    """The pieces at their places in one file; none may reach into the next."""
    data = b""
    for at, raw in sorted(pieces):
        assert len(data) <= at, (len(data), at)
        data = data.ljust(at, b"\0") + raw
    return data


def write_photo(path: Path, gps: Tags, orientation: int = 1) -> Path:
    """A JPEG photo whose place block holds exactly these tags."""
    main = {0x010F: (ASCII, "Apple"), 0x0110: (ASCII, "iPhone 15"), 0x0112: (SHORT, (orientation,)), 0x0132: (ASCII, TAKEN), GPS_PART: (LONG, (1024,))}
    block = _lay_out([(0, b"II\x2a\0" + struct.pack("<L", 8)), (8, tiff_part(main, 8)), (1024, tiff_part(gps, 1024))])
    Image.new("RGB", (64, 48), (30, 90, 160)).save(path, exif=b"Exif\0\0" + block)
    return path


def write_small_raw(
    path: Path, gps: Tags | None = None, *, first_bytes: bytes = b"II\x2a\0", preview_compression: int = 1, gps_at: int | None = None
) -> Path:
    """A camera raw file (see above). `first_bytes` and `preview_compression`: as in raw files that Pillow cannot open.
    `gps_at`: where the first part says that the GPS part lies, when that is wrong (a damaged file)."""
    width, height = RAW_SIZE
    preview = bytes((40, 90, 160)) * (RAW_PREVIEW_SIZE[0] * RAW_PREVIEW_SIZE[1])
    points = struct.pack(f"<{width * height}H", *(1200 + 40 * ((x * 7 + y * 3) % 50) for y in range(height) for x in range(width)))
    raw_part_at, exif_part_at, gps_part_at, preview_at = 1536, 2048, 2560, 4096
    points_at = preview_at + len(preview)
    main = {
        0x00FE: (LONG, (1,)),  # a preview
        0x0100: (LONG, (RAW_PREVIEW_SIZE[0],)),
        0x0101: (LONG, (RAW_PREVIEW_SIZE[1],)),
        0x0102: (SHORT, (8, 8, 8)),
        0x0103: (SHORT, (preview_compression,)),
        0x0106: (SHORT, (2,)),
        0x010F: (ASCII, "Apple"),
        0x0110: (ASCII, "iPhone 15 Pro"),
        0x0111: (LONG, (preview_at,)),
        0x0112: (SHORT, (1,)),
        0x0115: (SHORT, (3,)),
        0x0116: (LONG, (RAW_PREVIEW_SIZE[1],)),
        0x0117: (LONG, (len(preview),)),
        0x011C: (SHORT, (1,)),
        0x0131: (ASCII, "17.4"),
        0x0132: (ASCII, TAKEN),
        0x014A: (LONG, (raw_part_at,)),
        EXIF_PART: (LONG, (exif_part_at,)),
        0xC612: (BYTE, (1, 4, 0, 0)),  # DNGVersion
        0xC613: (BYTE, (1, 1, 0, 0)),
        0xC614: (ASCII, "iPhone 15 Pro"),
        0xC621: (SRATIONAL, (0.9, -0.2, -0.1, -0.4, 1.2, 0.2, -0.05, 0.15, 0.6)),  # ColorMatrix1
        0xC628: (RATIONAL, (0.5, 1.0, 0.6)),  # AsShotNeutral
        0xC65A: (SHORT, (21,)),
    }
    if gps is not None:
        main[GPS_PART] = (LONG, (gps_part_at if gps_at is None else gps_at,))
    raw_part = {
        0x00FE: (LONG, (0,)),
        0x0100: (LONG, (width,)),
        0x0101: (LONG, (height,)),
        0x0102: (SHORT, (16,)),
        0x0103: (SHORT, (1,)),
        0x0106: (SHORT, (32803,)),  # one colour at each point
        0x0111: (LONG, (points_at,)),
        0x0115: (SHORT, (1,)),
        0x0116: (LONG, (height,)),
        0x0117: (LONG, (len(points),)),
        0x011C: (SHORT, (1,)),
        0x828D: (SHORT, (2, 2)),
        0x828E: (BYTE, (0, 1, 1, 2)),
        0xC61A: (SHORT, (528,)),
        0xC61D: (SHORT, (4095,)),
    }
    exif_part = {0x9003: (ASCII, TAKEN), 0x9004: (ASCII, TAKEN), 0x9011: (ASCII, "-04:00"), 0xA434: (ASCII, LENS)}
    path.write_bytes(
        _lay_out(
            [
                (0, first_bytes + struct.pack("<L", 8)),
                (8, tiff_part(main, 8)),
                (raw_part_at, tiff_part(raw_part, raw_part_at)),
                (exif_part_at, tiff_part(exif_part, exif_part_at)),
                *([(gps_part_at, tiff_part(gps, gps_part_at))] if gps is not None else []),
                (preview_at, preview),
                (points_at, points),
            ]
        )
    )
    return path


def write_grey_tiff(
    path: Path, width: int, height: int, bits: int, data: bytes, *,
    compression: int = 1, white_is_zero: bool = False, sample_format: int | None = 1,
) -> Path:
    """A TIFF of one grey channel. `data`: its points (little-endian, or coded as `compression` says).
    `sample_format`: 1 whole numbers, 2 whole numbers with a sign, 3 floating point,
    None: the entry is left out, which the standard reads as 1."""
    tags = {
        0x0100: (LONG, (width,)),
        0x0101: (LONG, (height,)),
        0x0102: (SHORT, (bits,)),
        0x0103: (SHORT, (compression,)),
        0x0106: (SHORT, (0 if white_is_zero else 1,)),
        0x0111: (LONG, (1024,)),
        0x0115: (SHORT, (1,)),
        0x0116: (LONG, (height,)),
        0x0117: (LONG, (len(data),)),
    }
    if sample_format is not None:
        tags[0x0153] = (SHORT, (sample_format,))
    path.write_bytes(_lay_out([(0, b"II\x2a\0" + struct.pack("<L", 8)), (8, tiff_part(tags, 8)), (1024, data)]))
    return path
