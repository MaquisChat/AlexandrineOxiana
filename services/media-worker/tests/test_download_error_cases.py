"""The shared cases of "this error text of the downloader means this failure code" (FR-773).

tests/fixtures/download-error-cases.json is read here against the worker's own `map_error` and by
packages/library/src/capture/download-error-cases.test.ts against the library's stand-in worker, so
that the two tables cannot drift apart without a test failing.

The texts are what the real tools write (yt-dlp 2026.11.23, gallery-dl 1.32.19), word for word, a carriage
return included (FR-1029); a text that only an older version writes, or that was put together from
the sources and not recorded, says so in its `why`. Do not add an
invented one: the tools' own words are what the table has to read."""
import json
from pathlib import Path

import pytest

from ao_worker import download
from ao_worker.download import map_error

CASES_FILE = Path(__file__).resolve().parent / "fixtures" / "download-error-cases.json"
CASES = json.loads(CASES_FILE.read_text(encoding="utf-8"))
# Every code the table can name, and the general code when no pattern matches.
TABLE_CODES = {code for code, _ in download._ERROR_PATTERNS} | {"EXTRACTOR_ERROR"}


def test_every_case_is_well_formed():
    assert isinstance(CASES, list) and CASES
    for case in CASES:
        # `signedIn` (true only): the job used the browser's sign-in
        assert set(case) - {"signedIn"} == {"stderr", "code", "why"} and case.get("signedIn", True) is True, case
        assert all(isinstance(case[k], str) and case[k] for k in case if k != "signedIn"), case
        assert case["code"] in download.ERROR_CODES, case


@pytest.mark.parametrize("case", CASES, ids=[c["why"] for c in CASES])
def test_the_worker_names_each_case(case):
    assert map_error(case["stderr"], **({"signed_in": True} if case.get("signedIn") else {})) == case["code"]


def test_every_code_of_the_table_has_a_case():
    assert TABLE_CODES - {c["code"] for c in CASES} == set()
