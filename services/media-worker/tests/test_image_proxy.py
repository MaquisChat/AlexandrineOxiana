import struct
import threading
import time

import pytest
from PIL import Image, ImageFile, UnidentifiedImageError

from conftest import DNG_FILE, need_download
from picture_files import (
    ASCII, BYTE, DOUBLE, LENS, RATIONAL, RAW_SIZE, SHORT, SRATIONAL, TAKEN, write_grey_tiff, write_photo, write_small_raw,
)

GPS = 0x8825
EXIF_IFD = 0x8769


def _gps_decimal(gps):
    def dec(v, ref):
        d, m, s = (float(x) for x in v)
        val = d + m / 60 + s / 3600
        return -val if ref in ("S", "W") else val

    return round(dec(gps[2], gps[1]), 6), round(dec(gps[4], gps[3]), 6)


def test_heic_keep_location_resized_and_oriented(worker, heic_with_gps, tmp_path):
    out = tmp_path / "proxy.jpg"
    job = worker.run("image.proxy", str(heic_with_gps), str(out), {"location": "keep"})
    assert job["status"] == "done", job
    assert job["result"]["output"] == str(out)
    with Image.open(out) as im:
        assert im.format == "JPEG"
        assert max(im.size) <= 2560
        # orientation 6 applied: the 4032x3024 landscape becomes portrait
        assert im.size[1] > im.size[0]
        exif = im.getexif()
        assert exif.get(0x0112, 1) == 1
        assert exif[0x010F] == "Apple" and exif[0x0110] == "iPhone 15"
        assert exif.get_ifd(EXIF_IFD)[0x9003] == "2026:03:14 10:15:30"
        lat, lon = _gps_decimal(exif.get_ifd(GPS))
        assert abs(lat - 40.7128) < 1e-4 and abs(lon + 74.0060) < 1e-4
    meta = job["result"]["meta"]
    assert meta["width"] <= 2560 and meta["sourceFormat"] == "HEIF"


def test_heic_coarsen_location(worker, heic_with_gps, tmp_path):
    out = tmp_path / "proxy.jpg"
    job = worker.run("image.proxy", str(heic_with_gps), str(out), {"location": "coarsen", "maxEdge": 1000})
    assert job["status"] == "done", job
    with Image.open(out) as im:
        assert max(im.size) == 1000
        exif = im.getexif()
        gps = exif.get_ifd(GPS)
        assert _gps_decimal(gps) == (40.7, -74.0)
        assert 6 not in gps  # altitude dropped
        assert exif.get_ifd(EXIF_IFD)[0x9003] == "2026:03:14 10:15:30"


def test_heic_strip_location(worker, heic_with_gps, tmp_path):
    out = tmp_path / "proxy.jpg"
    job = worker.run("image.proxy", str(heic_with_gps), str(out), {"location": "strip"})
    assert job["status"] == "done", job
    with Image.open(out) as im:
        exif = im.getexif()
        assert GPS not in exif
        assert not exif.get_ifd(GPS)
        assert exif[0x0110] == "iPhone 15"


def test_dng_to_jpeg(worker, tmp_path):
    dng = need_download(DNG_FILE)
    out = tmp_path / "proxy.jpg"
    job = worker.run("image.proxy", str(dng), str(out), {"location": "strip"}, timeout=300)
    assert job["status"] == "done", job
    with Image.open(out) as im:
        assert im.format == "JPEG"
        assert max(im.size) <= 2560
        assert im.size[0] > 100


def test_png_to_jpeg(worker, tmp_path):
    src = tmp_path / "a.png"
    Image.new("RGBA", (300, 200), (10, 20, 30, 128)).save(src)
    out = tmp_path / "o.jpg"
    job = worker.run("image.proxy", str(src), str(out), {})
    assert job["status"] == "done", job
    with Image.open(out) as im:
        assert im.format == "JPEG" and im.size == (300, 200)


def test_unreadable_image_fails(worker, tmp_path):
    src = tmp_path / "bad.jpg"
    src.write_bytes(b"not an image")
    job = worker.run("image.proxy", str(src), str(tmp_path / "o.jpg"), {})
    assert job["status"] == "failed"
    assert job["error"]["code"] == "UNSUPPORTED_INPUT"
    assert str(tmp_path) not in job["error"]["message"]


def test_icc_profile_is_kept(worker, tmp_path):
    from PIL import ImageCms

    icc = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()
    src = tmp_path / "a.jpg"
    Image.new("RGB", (64, 48), (200, 10, 10)).save(src, icc_profile=icc)
    out = tmp_path / "o.jpg"
    assert worker.run("image.proxy", str(src), str(out), {})["status"] == "done"
    with Image.open(out) as im:
        assert im.info.get("icc_profile") == icc
    assert not any(p.name.startswith(".work-") for p in tmp_path.iterdir())


XMP_GPS = (
    b'<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">'
    b'<rdf:Description rdf:about="" xmlns:exif="http://ns.adobe.com/exif/1.0/" xmlns:photoshop="http://ns.adobe.com/photoshop/1.0/"'
    b' exif:GPSLatitude="40,42.768N" exif:GPSLongitude="74,0.36W" photoshop:City="Gotham"/>'
    b"</rdf:RDF></x:xmpmeta>"
)


def _jpeg_with_exif_and_xmp_gps(path):
    exif = Image.Exif()
    exif[0x010F] = "Apple"
    gps = exif.get_ifd(GPS)
    gps[1] = "N"
    gps[2] = (40.0, 42.0, 46.08)
    gps[3] = "W"
    gps[4] = (74.0, 0.0, 21.6)
    Image.new("RGB", (64, 48), (1, 2, 3)).save(path, exif=exif.tobytes(), xmp=XMP_GPS)


@pytest.mark.parametrize("mode", ["strip", "coarsen"])
def test_xmp_location_is_never_copied(worker, tmp_path, mode):
    """R83: a location-conditioned proxy carries no XMP (where a JPEG's second copy of the GPS lives)."""
    src = tmp_path / "a.jpg"
    _jpeg_with_exif_and_xmp_gps(src)
    with Image.open(src) as im:
        assert b"GPSLatitude" in im.info["xmp"]
    out = tmp_path / "o.jpg"
    job = worker.run("image.proxy", str(src), str(out), {"location": mode})
    assert job["status"] == "done", job
    raw = out.read_bytes()
    assert b"http://ns.adobe.com/xap/1.0/" not in raw and b"GPSLatitude" not in raw and b"Gotham" not in raw
    with Image.open(out) as im:
        assert "xmp" not in im.info
        gps = im.getexif().get_ifd(GPS)
        if mode == "strip":
            assert not gps
        else:
            assert _gps_decimal(gps) == (40.7, -74.0)


def test_coarsen_rounds_each_hemisphere_to_one_decimal(worker, tmp_path):
    src = tmp_path / "south.jpg"
    exif = Image.Exif()
    gps = exif.get_ifd(GPS)
    gps[1] = "S"
    gps[2] = (33.0, 52.0, 7.7)  # -33.86881
    gps[3] = "E"
    gps[4] = (151.0, 12.0, 33.0)  # 151.20917
    Image.new("RGB", (32, 32)).save(src, exif=exif.tobytes())
    out = tmp_path / "o.jpg"
    assert worker.run("image.proxy", str(src), str(out), {"location": "coarsen"})["status"] == "done"
    with Image.open(out) as im:
        assert _gps_decimal(im.getexif().get_ifd(GPS)) == (-33.9, 151.2)


def test_unknown_location_mode_is_rejected(worker, tmp_path):
    src = tmp_path / "a.png"
    Image.new("RGB", (8, 8)).save(src)
    status, body = worker.request("POST", "/jobs", {"type": "image.proxy", "input": str(src), "output": str(tmp_path / "o.jpg"), "params": {"location": "blur"}})
    assert status == 400, body


# FR-A20 / R379: nothing from the source's `info` rides along except the EXIF the worker builds and the ICC profile.
COMMENT = b"Participant Jane Roe, 12 Elm Street"
MODES = ["strip", "coarsen", "keep"]


def _no_free_text(out):
    raw = out.read_bytes()
    assert b"Jane" not in raw and b"Elm Street" not in raw and b"Roe" not in raw
    with Image.open(out) as im:
        assert not im.info.get("comment")


@pytest.mark.parametrize("mode", MODES)
def test_jpeg_comment_is_never_copied(worker, tmp_path, mode):
    src = tmp_path / "a.jpg"
    exif = Image.Exif()
    exif[0x010F] = "Apple"
    exif[0x0110] = "iPhone 15"
    exif.get_ifd(EXIF_IFD)[0x9003] = "2026:03:14 10:15:30"
    gps = exif.get_ifd(GPS)
    gps[1], gps[2], gps[3], gps[4] = "N", (40.0, 42.0, 46.08), "W", (74.0, 0.0, 21.6)
    Image.new("RGB", (64, 48), (1, 2, 3)).save(src, exif=exif.tobytes(), xmp=XMP_GPS, comment=COMMENT)
    with Image.open(src) as im:
        assert im.info["comment"] == COMMENT
    out = tmp_path / "o.jpg"
    job = worker.run("image.proxy", str(src), str(out), {"location": mode})
    assert job["status"] == "done", job
    _no_free_text(out)
    with Image.open(out) as im:
        got = im.getexif()
        assert got[0x010F] == "Apple" and got[0x0110] == "iPhone 15"
        assert got.get_ifd(EXIF_IFD)[0x9003] == "2026:03:14 10:15:30"
        if mode == "strip":
            assert not got.get_ifd(GPS)
        elif mode == "coarsen":
            assert _gps_decimal(got.get_ifd(GPS)) == (40.7, -74.0)


def test_gif_comment_is_never_copied(worker, tmp_path):
    src = tmp_path / "a.gif"
    Image.new("P", (40, 30)).save(src, comment=COMMENT)
    with Image.open(src) as im:
        assert im.info.get("comment") == COMMENT
    out = tmp_path / "o.jpg"
    assert worker.run("image.proxy", str(src), str(out), {})["status"] == "done"
    _no_free_text(out)


def test_png_text_chunk_is_never_copied(worker, tmp_path):
    from PIL.PngImagePlugin import PngInfo

    src = tmp_path / "a.png"
    meta = PngInfo()
    meta.add_text("Comment", "Participant Jane Roe, 12 Elm Street")
    Image.new("RGB", (40, 30)).save(src, pnginfo=meta)
    out = tmp_path / "o.jpg"
    assert worker.run("image.proxy", str(src), str(out), {})["status"] == "done"
    _no_free_text(out)


def test_icc_profile_survives_next_to_a_comment(worker, tmp_path):
    from PIL import ImageCms

    icc = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()
    src = tmp_path / "a.jpg"
    Image.new("RGB", (64, 48)).save(src, icc_profile=icc, comment=COMMENT)
    out = tmp_path / "o.jpg"
    assert worker.run("image.proxy", str(src), str(out), {})["status"] == "done"
    _no_free_text(out)
    with Image.open(out) as im:
        assert im.info.get("icc_profile") == icc


def test_dpi_and_jfif_extras_do_not_break_the_proxy(worker, tmp_path):
    src = tmp_path / "a.jpg"
    Image.new("RGB", (120, 80)).save(src, dpi=(300, 300), comment=COMMENT)
    with Image.open(src) as im:
        assert im.info.get("dpi") and im.info.get("jfif")
    out = tmp_path / "o.jpg"
    assert worker.run("image.proxy", str(src), str(out), {})["status"] == "done"
    with Image.open(out) as im:
        assert im.format == "JPEG" and im.size == (120, 80)
    _no_free_text(out)


# ---------- FR-1055: the raw files of most cameras and phones ----------
# They are TIFF files: the time of capture and the place lie in inner parts, which Pillow reads only when it is asked.

GOOD_PLACE = {1: (ASCII, "N"), 2: (RATIONAL, (40, 42, 46.08)), 3: (ASCII, "W"), 4: (RATIONAL, (74, 0, 21.6))}


@pytest.mark.parametrize("mode", MODES)
def test_raw_photo_with_its_details_in_inner_parts_gets_a_copy(worker, tmp_path, mode):
    src = write_small_raw(tmp_path / "IMG_0001.DNG", GOOD_PLACE)
    with Image.open(src) as im:  # the kind of file that matters here: Pillow opens it and finds both inner parts
        assert im.format == "TIFF" and im.getexif().get_ifd(EXIF_IFD) and im.getexif().get_ifd(GPS)
    out = tmp_path / "proxy.jpg"
    job = worker.run("image.proxy", str(src), str(out), {"location": mode})
    assert job["status"] == "done", job
    assert job["result"]["meta"]["sourceFormat"] == "RAW"
    with Image.open(out) as im:
        assert im.size == RAW_SIZE  # the photo, not the small preview inside the file
        exif = im.getexif()
        assert exif[0x010F] == "Apple" and exif[0x0110] == "iPhone 15 Pro"
        inner = exif.get_ifd(EXIF_IFD)
        assert inner[0x9003] == TAKEN and inner[0x9011] == "-04:00" and inner[0xA434] == LENS
        gps = exif.get_ifd(GPS)
        if mode == "strip":
            assert GPS not in exif and not gps
        elif mode == "coarsen":
            assert set(gps) == {0, 1, 2, 3, 4} and _gps_decimal(gps) == (40.7, -74.0)
        else:
            assert _gps_decimal(gps) == (40.7128, -74.006)


@pytest.mark.parametrize("place", [{}, {"gps": GOOD_PLACE, "gps_at": 10**6}, {"gps": GOOD_PLACE, "gps_at": 4700}], ids=["none", "outside the file", "among the raw points"])
def test_raw_photo_without_a_readable_place_part_gets_a_copy_too(worker, tmp_path, place):
    src = write_small_raw(tmp_path / "IMG_0001.DNG", **place)
    for mode in MODES:
        out = tmp_path / f"{mode}.jpg"
        job = worker.run("image.proxy", str(src), str(out), {"location": mode})
        assert job["status"] == "done", (mode, job)
        with Image.open(out) as im:
            exif = im.getexif()
            assert exif[0x0110] == "iPhone 15 Pro" and exif.get_ifd(EXIF_IFD)[0x9003] == TAKEN
            assert not exif.get_ifd(GPS)


# ---------- FR-1056: a place block that holds nothing, or something else than the standard says ----------

NOTHING, ENDLESS = (0, 0), (1, 0)  # 0/0 is what cameras without a place write; Pillow reads both as "not a number"
BROKEN_PLACES = {
    "empty, as real phones and cameras write it": {1: (ASCII, ""), 2: (RATIONAL, (NOTHING,) * 3), 3: (ASCII, ""), 4: (RATIONAL, (NOTHING,) * 3)},
    "seconds of 0/0, as in a real photo": {**GOOD_PLACE, 2: (RATIONAL, (40, 42.768, NOTHING)), 4: (RATIONAL, (74, 0.36, NOTHING))},
    "seconds of 1/0": {**GOOD_PLACE, 2: (RATIONAL, (40, 42.768, ENDLESS)), 4: (RATIONAL, (74, 0.36, ENDLESS))},
    "floating point, not a number": {**GOOD_PLACE, 2: (DOUBLE, (float("nan"),) * 3), 4: (DOUBLE, (float("nan"),) * 3)},
    "floating point, infinite": {**GOOD_PLACE, 2: (DOUBLE, (40.0, 42.768, float("inf"))), 4: (DOUBLE, (float("inf"), 0.0, 0.0))},
    "only the longitude is 0/0": {**GOOD_PLACE, 4: (RATIONAL, (NOTHING,) * 3)},
    "only the latitude is 0/0": {**GOOD_PLACE, 2: (RATIONAL, (NOTHING,) * 3)},
    "no longitude": {1: GOOD_PLACE[1], 2: GOOD_PLACE[2]},
    "no letters": {2: GOOD_PLACE[2], 4: GOOD_PLACE[4]},
    "empty letters": {**GOOD_PLACE, 1: (ASCII, ""), 3: (ASCII, "")},
    "letters of the other axis": {**GOOD_PLACE, 1: (ASCII, "W"), 3: (ASCII, "N")},
    "only the degrees of the latitude are 0/0": {**GOOD_PLACE, 2: (RATIONAL, (NOTHING, 42, 46.08))},
    "only the degrees of the longitude are 0/0": {**GOOD_PLACE, 4: (RATIONAL, (NOTHING, 0, 21.6))},
    "only the latitude has a letter of the other axis": {**GOOD_PLACE, 1: (ASCII, "W")},
    "only the longitude has a letter of the other axis": {**GOOD_PLACE, 3: (ASCII, "N")},
    "letters that are numbers": {**GOOD_PLACE, 1: (SHORT, (78,)), 3: (SHORT, (87,))},
    "minutes over 60": {**GOOD_PLACE, 4: (RATIONAL, (74, 3601, 0))},
    "seconds over 60": {**GOOD_PLACE, 2: (RATIONAL, (40, 42, 4608))},
    "degrees and minutes in one number": {**GOOD_PLACE, 2: (RATIONAL, (4042.768, 0, 0)), 4: (RATIONAL, (7400.36, 0, 0))},
    "a latitude over 90": {**GOOD_PLACE, 2: (RATIONAL, (90, 0, 1))},
    "a longitude over 180": {**GOOD_PLACE, 4: (RATIONAL, (180, 0, 1))},
    "numbers below zero": {**GOOD_PLACE, 4: (SRATIONAL, (-74, 0, 21.6))},
    "texts": {**GOOD_PLACE, 2: (ASCII, "40 42 46.08"), 4: (ASCII, "74 0 21.6")},
    "texts of three digits": {**GOOD_PLACE, 2: (ASCII, "407"), 4: (ASCII, "740")},
    "single bytes": {**GOOD_PLACE, 2: (BYTE, (40, 42, 46)), 4: (BYTE, (74, 0, 21))},
    "one number": {**GOOD_PLACE, 2: (RATIONAL, (40.7128,)), 4: (RATIONAL, (74.006,))},
    "two numbers": {**GOOD_PLACE, 2: (RATIONAL, (40, 42.768)), 4: (RATIONAL, (74, 0.36))},
    "four numbers": {**GOOD_PLACE, 2: (RATIONAL, (40, 42, 46.08, 0)), 4: (RATIONAL, (74, 0, 21.6, 0))},
    "only a destination and the name of an area": {19: GOOD_PLACE[1], 20: GOOD_PLACE[2], 21: GOOD_PLACE[3], 22: GOOD_PLACE[4], 28: (ASCII, "12 Elm Street")},
}


@pytest.mark.parametrize("form", BROKEN_PLACES)
def test_broken_place_never_stops_the_copy_and_never_reaches_it(worker, tmp_path, form):
    """Rounded or removed (`coarsen`, `strip`), such a block leaves nothing of itself; the copy is made in every setting."""
    gps = BROKEN_PLACES[form]
    photos = [write_photo(tmp_path / "level.jpg", gps), write_photo(tmp_path / "upright.jpg", gps, orientation=6), write_small_raw(tmp_path / "raw.dng", gps)]
    for src in photos:
        for mode in MODES:
            out = tmp_path / f"{src.stem}-{mode}.jpg"
            job = worker.run("image.proxy", str(src), str(out), {"location": mode})
            assert job["status"] == "done", (src.name, mode, job)
            with Image.open(out) as im:
                assert im.size == ((48, 64) if src.stem == "upright" else (64, 48)), (src.name, mode)
                exif = im.getexif()
                assert exif[0x0110].startswith("iPhone 15") and exif[0x0132] == TAKEN, (src.name, mode)
                if mode != "keep":
                    assert GPS not in exif and not exif.get_ifd(GPS), (src.name, mode)


@pytest.mark.parametrize("place, rounded", [
    ((("N", 40, 42, 46.08), ("W", 74, 0, 21.6)), (("N", 40, 42, 0), ("W", 74, 0, 0))),
    ((("n", 40, 59, 59.99), ("w", 74, 59, 60)), (("N", 41, 0, 0), ("W", 75, 0, 0))),
    ((("S", 89, 59, 59.9), ("E", 179, 59, 59.9)), (("S", 90, 0, 0), ("E", 180, 0, 0))),
    ((("S", 33, 52, 7.7), ("W", 0, 3, 1)), (("S", 33, 54, 0), ("W", 0, 6, 0))),
])
def test_rounded_place_holds_nothing_finer_than_a_tenth_of_a_degree(worker, tmp_path, place, rounded):
    """A tenth of a degree is six minutes: whole steps of six minutes and no seconds, and no other place detail."""
    (ns, *lat), (ew, *lon) = place
    gps = {1: (ASCII, ns), 2: (RATIONAL, tuple(lat)), 3: (ASCII, ew), 4: (RATIONAL, tuple(lon)), 6: (RATIONAL, (10.5,)), 29: (ASCII, "2026:03:14")}
    out = tmp_path / "o.jpg"
    assert worker.run("image.proxy", str(write_photo(tmp_path / "a.jpg", gps)), str(out), {"location": "coarsen"})["status"] == "done"
    with Image.open(out) as im:
        got = im.getexif().get_ifd(GPS)
    assert set(got) == {0, 1, 2, 3, 4}
    assert ((got[1], *map(float, got[2])), (got[3], *map(float, got[4]))) == rounded


@pytest.mark.parametrize("mode", MODES)
@pytest.mark.parametrize("kind", ["P", "LA", "RGB"])
def test_first_page_of_several_keeps_its_date_and_place(worker, tmp_path, kind, mode):
    """Pillow has not read the inner parts of such a TIFF when the picture is loaded: they must be read before it is closed."""
    exif = Image.Exif()
    exif.get_ifd(EXIF_IFD)[0x9003] = TAKEN
    exif.get_ifd(GPS).update({1: "N", 2: (40.0, 42.0, 46.08), 3: "W", 4: (74.0, 0.0, 21.6)})
    src = tmp_path / "scan.tif"
    page = Image.new(kind, (64, 48))
    page.save(src, save_all=True, append_images=[page], exif=exif.tobytes())
    with Image.open(src) as im:
        assert im.n_frames == 2 and im.mode == kind
        assert im.getexif().get_ifd(EXIF_IFD) and im.getexif().get_ifd(GPS)
    out = tmp_path / "o.jpg"
    job = worker.run("image.proxy", str(src), str(out), {"location": mode})
    assert job["status"] == "done", job
    with Image.open(out) as im:
        got = im.getexif()
        assert got.get_ifd(EXIF_IFD).get(0x9003) == TAKEN
        gps = got.get_ifd(GPS)
        if mode == "strip":
            assert GPS not in got and not gps
        else:
            assert _gps_decimal(gps) == ((40.7, -74.0) if mode == "coarsen" else (40.7128, -74.006))


# The colours of the corners once the picture is upright, from the top left clockwise; stored: red, green, blue, white.
@pytest.mark.parametrize("orientation, corners", [(1, "RGBW"), (2, "GRWB"), (3, "BWRG"), (4, "WBGR"), (5, "RWBG"), (6, "WRGB"), (7, "BGRW"), (8, "GBWR")])
def test_picture_is_turned_upright(worker, tmp_path, orientation, corners):
    colours = {"R": (255, 0, 0), "G": (0, 255, 0), "B": (0, 0, 255), "W": (255, 255, 255)}
    img = Image.new("RGB", (64, 48))
    for letter, at in zip("RGBW", [(0, 0), (32, 0), (32, 24), (0, 24)]):
        img.paste(colours[letter], (*at, at[0] + 32, at[1] + 24))
    exif = Image.Exif()
    exif[0x0112] = orientation
    src = tmp_path / "a.jpg"
    img.save(src, exif=exif, quality=95)
    out = tmp_path / "o.jpg"
    assert worker.run("image.proxy", str(src), str(out), {})["status"] == "done"
    with Image.open(out) as im:
        w, h = im.size
        assert (w, h) == ((64, 48) if orientation < 5 else (48, 64))
        points = [im.getpixel(at) for at in [(6, 6), (w - 7, 6), (w - 7, h - 7), (6, h - 7)]]
    got = "".join(min(colours, key=lambda c: sum(abs(a - b) for a, b in zip(colours[c], p))) for p in points)
    assert got == corners


# ---------- FR-1057: very large pictures, and files that were cut off ----------

# A white page in the code of fax machines and scanners (CCITT group 4) needs one bit for each row: the file stays tiny.
FAX = {"bits": 1, "compression": 4, "white_is_zero": True}


@pytest.mark.parametrize("size", [(16320, 12240), (14043, 19866)], ids=["a phone's 200 megapixels", "an A1 page at 600 dpi"])
def test_very_large_picture_gets_a_copy(worker, tmp_path, size):
    """200 and 279 million points; Pillow by itself stops at 179 million."""
    src = write_grey_tiff(tmp_path / "page.tif", *size, data=b"\xff" * (size[1] // 8 + 1) + b"\x00\x10\x01", **FAX)
    out = tmp_path / "o.jpg"
    job = worker.run("image.proxy", str(src), str(out), {})
    assert job["status"] == "done", job
    with Image.open(out) as im:
        assert max(im.size) == 2560 and abs(im.size[0] / im.size[1] - size[0] / size[1]) < 0.001
        assert im.convert("L").getextrema()[0] >= 254


def test_picture_above_the_limit_is_not_a_supported_image(worker, tmp_path):
    """Refused by its size alone, before any memory is asked for."""
    src = write_grey_tiff(tmp_path / "map.tif", 20000, 15001, data=b"\xff" * 1876, **FAX)
    job = worker.run("image.proxy", str(src), str(tmp_path / "o.jpg"), {})
    assert job["status"] == "failed"
    assert (job["error"]["code"], job["error"]["message"]) == ("UNSUPPORTED_INPUT", "the input is not a supported image")
    assert not (tmp_path / "o.jpg").exists()


def _held_open(monkeypatch, at="its end"):
    """Every copy waits near its end, or where its picture is read into memory, until `go` is set; `inside` counts those
    that are there at the same time."""
    from ao_worker import image_proxy

    monkeypatch.setattr(image_proxy, "LARGE_POINTS", 64 * 48, raising=False)
    go, inside, build, load = threading.Event(), [], image_proxy.build_exif, ImageFile.ImageFile.load

    def waits(src, mode):
        inside.append(1)
        go.wait(30)
        return build(src, mode)

    def reads(picture):
        if picture.tile:  # not read yet
            inside.append(1)
            go.wait(30)
        return load(picture)

    if at == "its end":
        monkeypatch.setattr(image_proxy, "build_exif", waits)
    else:
        monkeypatch.setattr(ImageFile.ImageFile, "load", reads)
    return go, inside


def _until(true, seconds=10.0):
    end = time.monotonic() + seconds
    while not true() and time.monotonic() < end:
        time.sleep(0.02)
    return true()


@pytest.mark.parametrize("at", ["the reading", "its end"])
@pytest.mark.parametrize("size, together", [((64, 48), 2), ((64, 49), 1)], ids=["others", "large"])
def test_large_pictures_are_opened_one_at_a_time(worker, tmp_path, monkeypatch, size, together, at):
    """Two jobs run at once, and the memory of two very large pictures is more than a computer of 8 GB has."""
    src = tmp_path / "a.png"
    Image.new("RGBA", size).save(src)
    go, inside = _held_open(monkeypatch, at)
    ids = [worker.submit("image.proxy", str(src), str(tmp_path / f"{i}.jpg")) for i in range(2)]
    try:
        assert _until(lambda: len(inside) >= together)
        time.sleep(0.5)
        assert len(inside) == together
    finally:
        go.set()
    assert [worker.wait(i)["status"] for i in ids] == ["done", "done"]


def test_large_picture_that_waits_can_be_cancelled(worker, tmp_path, monkeypatch):
    go, inside = _held_open(monkeypatch)
    src = tmp_path / "a.png"
    Image.new("RGB", (64, 49)).save(src)
    first, second = (worker.submit("image.proxy", str(src), str(tmp_path / f"{i}.jpg")) for i in range(2))
    try:
        assert _until(lambda: len(inside) == 1)
        waiting = second if worker.get(second)["progress"] == 0 else first
        worker.request("POST", f"/jobs/{waiting}/cancel")
        assert worker.wait(waiting, timeout=5)["status"] == "cancelled"
    finally:
        go.set()
    assert worker.wait(first if waiting == second else second)["status"] == "done"
    assert worker.run("image.proxy", str(src), str(tmp_path / "next.jpg"))["status"] == "done"  # the place is free again


def test_two_pictures_that_are_not_large_are_smaller_than_one_of_the_largest():
    """The other tests put a small number in the place of the real one; this holds the real one."""
    from ao_worker import image_proxy

    assert image_proxy.LARGE_POINTS <= 100_000_000 < image_proxy.MAX_POINTS / 2


def test_large_picture_that_fails_lets_the_next_one_in(worker, tmp_path, monkeypatch):
    from ao_worker import image_proxy

    monkeypatch.setattr(image_proxy, "LARGE_POINTS", 64 * 48)
    monkeypatch.setattr(image_proxy, "_large", threading.Lock())  # a failure here does not stop the tests after it
    job = worker.run("image.proxy", str(_ends_too_early(tmp_path / "cut.jpg")), str(tmp_path / "cut-copy.jpg"), {})
    assert job["status"] == "failed" and job["error"]["code"] == "UNSUPPORTED_INPUT"
    good = tmp_path / "good.png"
    Image.new("RGB", (64, 49)).save(good)
    assert worker.run("image.proxy", str(good), str(tmp_path / "o.jpg"), {}, timeout=10)["status"] == "done"


def test_large_picture_that_is_cancelled_while_it_is_worked_on_lets_the_next_one_in(worker, tmp_path, monkeypatch):
    from ao_worker import image_proxy

    monkeypatch.setattr(image_proxy, "_large", threading.Lock())
    go, inside = _held_open(monkeypatch)
    src = tmp_path / "a.png"
    Image.new("RGB", (64, 49)).save(src)
    job = worker.submit("image.proxy", str(src), str(tmp_path / "o.jpg"))
    try:
        assert _until(lambda: len(inside) == 1)
        worker.request("POST", f"/jobs/{job}/cancel")
    finally:
        go.set()
    assert worker.wait(job, timeout=10)["status"] == "cancelled"
    assert _until(lambda: not image_proxy._large.locked())


@pytest.mark.parametrize("name, opened", [("a.webp", False), ("a.png", True)])
def test_webp_has_a_lower_limit_than_the_other_kinds(worker, tmp_path, monkeypatch, name, opened):
    from ao_worker import image_proxy

    assert 150_000_000 <= image_proxy.MAX_WEBP_POINTS <= 180_000_000
    monkeypatch.setattr(image_proxy, "MAX_WEBP_POINTS", 64 * 48)
    Image.new("RGBA", (64, 49)).save(tmp_path / name)
    job = worker.run("image.proxy", str(tmp_path / name), str(tmp_path / "o.jpg"), {})
    assert job["status"] == ("done" if opened else "failed"), job
    Image.new("RGBA", (64, 48)).save(tmp_path / name)
    assert worker.run("image.proxy", str(tmp_path / name), str(tmp_path / "o.jpg"), {})["status"] == "done"


def _ends_too_early(path):
    """A picture whose points end before the file says they do."""
    from pillow_heif import register_heif_opener

    register_heif_opener()
    Image.effect_noise((16, 12), 80).resize((256, 192), Image.Resampling.NEAREST).convert("RGB").save(path)
    data = bytearray(path.read_bytes())
    if path.suffix == ".heic":
        data[data.index(b"mdat") + 4] = 0x7F  # the length written before the picture's own data
    else:
        del data[-len(data) // 20 :]
    path.write_bytes(data)
    return path


@pytest.mark.parametrize("name, error", [("a.heic", EOFError), ("a.avif", SyntaxError), ("a.jpg", OSError), ("a.png", OSError), ("a.webp", OSError)])
def test_picture_that_was_cut_off_is_not_a_supported_image(worker, tmp_path, name, error):
    src = _ends_too_early(tmp_path / name)
    with pytest.raises(error), Image.open(src) as im:  # how each reader says it
        im.load()
    job = worker.run("image.proxy", str(src), str(tmp_path / "o.jpg"), {})
    assert job["status"] == "failed"
    assert (job["error"]["code"], job["error"]["message"]) == ("UNSUPPORTED_INPUT", "the input is not a supported image")


# ---------- FR-1057: grey pictures of more than 8 bits ----------

NAN, INF = float("nan"), float("inf")
RAMP = [round(x * 65535 / 255) for x in range(256)]  # from black to white


def _grey_picture(path, kind):
    """The same ramp from black to white in each form."""
    rows = 64

    def tiff(bits, fmt, points, **more):
        return write_grey_tiff(path, 256, rows, bits, struct.pack(f"<{256 * rows}{fmt}", *(points * rows)), **more)

    if kind == "whole numbers of 16 bits":
        return tiff(16, "H", RAMP)
    if kind == "16 bits, white is zero":
        return tiff(16, "H", [65535 - v for v in RAMP], white_is_zero=True)
    if kind == "16 bits with a sign":
        return tiff(16, "h", [v // 32 - 500 for v in RAMP], sample_format=2)
    if kind == "32 bits with a sign":  # half of the values are below zero
        return tiff(32, "i", [v * 65536 - 2**31 for v in RAMP], sample_format=2)
    if kind == "32 bits without a sign":
        return tiff(32, "I", [v * 65537 for v in RAMP])
    if kind == "32 bits, the sign is not mentioned":
        return tiff(32, "I", [v * 65537 for v in RAMP], sample_format=None)
    if kind == "floating point, 0 to 1":
        return tiff(32, "f", [v / 65535 for v in RAMP], sample_format=3)
    if kind == "floating point, white is zero":
        return tiff(32, "f", [1 - v / 65535 for v in RAMP], sample_format=3, white_is_zero=True)
    if kind == "floating point with holes":
        return tiff(32, "f", [-INF, NAN, *(v / 65535 for v in RAMP[2:255]), INF], sample_format=3)
    if kind == "12 bits":
        twelve = [v >> 4 for v in RAMP]
        row = b"".join(bytes((a >> 4, (a & 15) << 4 | b >> 8, b & 255)) for a, b in zip(twelve[::2], twelve[1::2]))
        return write_grey_tiff(path, 256, rows, 12, row * rows)
    order = "I;16B" if kind == "16 bits, the high byte first" else "I;16"
    Image.frombytes(order, (256, rows), struct.pack(f"{'>' if order == 'I;16B' else '<'}{256 * rows}H", *(RAMP * rows))).save(path)
    return path


@pytest.mark.parametrize("kind, name", [
    ("whole numbers of 16 bits", "scan.tif"),
    ("16 bits, the high byte first", "scan.tif"),
    ("16 bits, white is zero", "scan.tif"),
    ("12 bits", "scan.tif"),
    ("16 bits in a PNG", "scan.png"),
    ("16 bits with a sign", "heights.tif"),
    ("32 bits with a sign", "heights.tif"),
    ("32 bits without a sign", "counts.tif"),
    ("32 bits, the sign is not mentioned", "counts.tif"),
    ("floating point, 0 to 1", "microscope.tif"),
    ("floating point, white is zero", "microscope.tif"),
    ("floating point with holes", "microscope.tif"),
])
def test_grey_picture_of_more_than_8_bits_keeps_its_greys(worker, tmp_path, kind, name):
    out = tmp_path / "o.jpg"
    job = worker.run("image.proxy", str(_grey_picture(tmp_path / name, kind)), str(out), {"quality": 100})
    assert job["status"] == "done", job
    with Image.open(out) as im:
        assert im.mode == "RGB" and im.size == (256, 64)
        got = [im.getpixel((x, 32)) for x in range(256)]
    assert max(abs(v - x) for x, point in enumerate(got) for v in point) <= 3, got[::16]


def test_grey_picture_with_its_darkest_and_brightest_rows_at_the_bottom(worker, tmp_path):
    """It is worked on in parts of 256 rows: the whole picture decides what is black and white."""
    values = [0.5] * 598 + [0.0, 1.0]
    src = write_grey_tiff(tmp_path / "tall.tif", 32, 600, 32, b"".join(struct.pack("<32f", *[v] * 32) for v in values), sample_format=3)
    out = tmp_path / "o.jpg"
    job = worker.run("image.proxy", str(src), str(out), {"quality": 100})
    assert job["status"] == "done", job
    with Image.open(out) as im:
        assert all(abs(im.getpixel((16, y))[0] - 128) <= 3 for y in (0, 255, 256, 511, 512, 580))
        assert im.getpixel((16, 598))[0] < 60 and im.getpixel((16, 599))[0] > 195


def test_dark_16_bit_pgm_stays_dark(worker, tmp_path):
    """Its white is fixed, as in every file of whole numbers of 16 bits: the values that it uses do not decide."""
    src = tmp_path / "scan.pgm"
    src.write_bytes(b"P5 256 64 65535\n" + struct.pack(f">{256 * 64}H", *([v // 2 for v in RAMP] * 64)))
    out = tmp_path / "o.jpg"
    assert worker.run("image.proxy", str(src), str(out), {"quality": 100})["status"] == "done"
    with Image.open(out) as im:
        assert all(abs(im.getpixel((x, 32))[0] - x / 2) <= 3 for x in range(256))


@pytest.mark.parametrize("value", [0.5, NAN])
def test_floating_point_picture_of_one_value_gets_a_copy(worker, tmp_path, value):
    src = write_grey_tiff(tmp_path / "flat.tif", 40, 30, 32, struct.pack("<1200f", *[value] * 1200), sample_format=3)
    job = worker.run("image.proxy", str(src), str(tmp_path / "o.jpg"), {})
    assert job["status"] == "done", job


@pytest.mark.parametrize("name, made", [("P1020593.RW2", {"first_bytes": b"IIU\0"}), ("IMGP0001.PEF", {"preview_compression": 65535})])
def test_panasonic_and_pentax_raw_photos_get_a_copy(worker, tmp_path, name, made):
    src = write_small_raw(tmp_path / name, **made)
    with pytest.raises(UnidentifiedImageError):
        Image.open(src)  # like the real ones: only the raw reader opens them
    out = tmp_path / "o.jpg"
    job = worker.run("image.proxy", str(src), str(out), {})
    assert job["status"] == "done", job
    assert job["result"]["meta"]["sourceFormat"] == "RAW"
    with Image.open(out) as im:
        assert im.size == RAW_SIZE


@pytest.mark.parametrize("name, wrong", [("a.jpg", OSError(5, "Input/output error")), ("a.dng", OSError(12, "Cannot allocate memory")), ("b.dng", MemoryError()), ("c.dng", "LibRawUnsufficientMemoryError")])
def test_a_read_error_or_no_memory_is_not_called_an_unsupported_picture(worker, tmp_path, monkeypatch, name, wrong):
    """FR-1059: UNSUPPORTED_INPUT is final in the library; what may pass gets another attempt."""
    import rawpy

    src = tmp_path / name
    Image.new("RGB", (30, 20)).save(src, "JPEG")
    if isinstance(wrong, str):
        wrong = getattr(rawpy, wrong)(-100007)

    def fails(*_a, **_k):
        raise wrong

    monkeypatch.setattr(rawpy, "imread", fails)
    monkeypatch.setattr(Image.Image, "load", fails)
    job = worker.run("image.proxy", str(src), str(tmp_path / "o.jpg"), {})
    assert job["status"] == "failed" and job["error"]["code"] != "UNSUPPORTED_INPUT", job


def test_an_unreadable_raw_file_is_unsupported(worker, tmp_path):
    src = tmp_path / "bad.dng"
    src.write_bytes(b"not a raw file")
    assert worker.run("image.proxy", str(src), str(tmp_path / "o.jpg"), {})["error"]["code"] == "UNSUPPORTED_INPUT"
