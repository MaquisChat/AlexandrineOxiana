"""The conversion of the picture-post tool's comments file to the app's saved-comment rows
(ao_worker/instaloader_comments.py).

tests/fixtures/instaloader-comments/ holds one invented thread: twice in the tool's own nested shape
(thread.raw.json as written for posts with many comments, thread.web.raw.json in the older shape; the
format study of 16 December 2026, sections 4.4 and 10) and once as the exact bytes `comments_json`
must return for either of them (thread.rows.json). The rows file is there for the library's tests of
the app's reader as well, so that the two sides cannot drift apart without a test failing.

Everything here is invented: names, texts, addresses and ids. A case is named after the kind of value
it tries, never after the value."""
import ast
import copy
import inspect
import json
from pathlib import Path

import pytest

from ao_worker.instaloader_comments import comments_json, normalize_comments, reported_comment_count

MODULE = inspect.getmodule(normalize_comments)
FIXTURES = Path(__file__).resolve().parent / "fixtures" / "instaloader-comments"
RAW_FILES = pytest.mark.parametrize("name", ["thread.raw.json", "thread.web.raw.json"],
                                    ids=["many-comments-shape", "older-shape"])
# The nine keys a row may have, in the order they are written.
ROW_KEYS = ["id", "parent", "text", "author", "author_id", "author_is_uploader", "author_thumbnail", "like_count",
            "timestamp"]
COUNT_KEYS = {"parents", "replies", "unlinked_replies", "without_id", "dropped", "duplicates"}
LATEST_TIMESTAMP = 4102444800  # 1 January 2100 UTC, in seconds
MISSING = object()  # stands for a key the input does not have


# ---------- helpers ----------

def read(name):
    return json.loads((FIXTURES / name).read_text(encoding="utf-8"))


def obj(**keys):
    """A JSON object of the input. A key given as MISSING is left out."""
    return {key: value for key, value in keys.items() if value is not MISSING}


def tally(**counted):
    """The six counts: zero unless given."""
    return {"parents": 0, "replies": 0, "unlinked_replies": 0, "without_id": 0, "dropped": 0, "duplicates": 0,
            **counted}


def things_in(raw):
    """How many things the input holds that must each end as a row, as a duplicate or as dropped."""
    total = 0
    for entry in raw:
        total += 1
        answers = entry.get("answers") if isinstance(entry, dict) else None
        if isinstance(answers, list):
            for reply in answers:
                total += 1
                own = reply.get("answers") if isinstance(reply, dict) else None
                total += len(own) if isinstance(own, list) else int(own is not None)
        elif answers is not None:
            total += 1
    return total


def is_identifier(value):
    # U+FEFF counts as padding: the app's reader trims with JavaScript's trim(), which removes it.
    return (type(value) is str and value != "" and value == value.strip() and value != "root"
            and not value.startswith("\ufeff") and not value.endswith("\ufeff"))


def convert(raw, **options):
    """`normalize_comments`, with the checks that must hold whatever the input is."""
    before = repr(raw)
    result = normalize_comments(raw, **options)
    assert repr(raw) == before, "the input was changed"
    assert type(result) is tuple and len(result) == 2
    rows, counts = result
    assert type(rows) is list
    assert type(counts) is dict and set(counts) == COUNT_KEYS
    assert all(type(number) is int and number >= 0 for number in counts.values())

    written = set()
    for row in rows:
        assert type(row) is dict
        assert list(row) == [key for key in ROW_KEYS if key in row], "only the nine keys, in their order"
        assert type(row.get("text")) is str
        # No two rows share an id, and a parent is always an earlier row: never the row itself, never a missing one.
        assert "id" not in row or (is_identifier(row["id"]) and row["id"] not in written)
        assert "parent" not in row or row["parent"] == "root" or row["parent"] in written
        assert "author" not in row or (type(row["author"]) is str and row["author"].strip() != "")
        assert "author_id" not in row or is_identifier(row["author_id"])
        assert "author_is_uploader" not in row or row["author_is_uploader"] is True
        assert "author_thumbnail" not in row or (
            type(row["author_thumbnail"]) is str and row["author_thumbnail"].startswith(("https://", "http://")))
        assert "like_count" not in row or (type(row["like_count"]) is int and row["like_count"] >= 0)
        assert "timestamp" not in row or (
            type(row["timestamp"]) is int and 0 < row["timestamp"] <= LATEST_TIMESTAMP)
        if "id" in row:
            written.add(row["id"])

    top = sum(row.get("parent") == "root" for row in rows)
    assert counts["parents"] == top and counts["replies"] == len(rows) - top
    assert counts["unlinked_replies"] == sum("parent" not in row for row in rows)
    assert counts["without_id"] == sum("id" not in row for row in rows)
    assert len(rows) + counts["dropped"] + counts["duplicates"] == things_in(raw), "something was not accounted for"

    text = comments_json(rows)
    assert type(text) is str and text.isascii() and len(text.splitlines()) == 1
    assert json.loads(text) == rows
    return rows, counts


def assert_rows(rows, expected):
    assert rows == expected
    # `==` takes True for 1 and ignores the order of keys. The printed form does neither.
    assert repr(rows) == repr(expected)


def thread(**fields):
    """One parent with one reply in the tool's shape, both carrying the same further keys."""
    return [obj(id=1, text="p", **fields, answers=[obj(id=2, text="r", **fields)])]


def thread_rows(**written):
    """The two rows of `thread` when exactly these further keys are written (name them in row order)."""
    return [{"id": "1", "parent": "root", "text": "p", **written}, {"id": "2", "parent": "1", "text": "r", **written}]


def converted_thread(**fields):
    rows, counts = convert(thread(**fields))
    assert counts == tally(parents=1, replies=1)
    return rows


# ---------- A. the invented thread of the fixtures ----------

THREAD_ROWS = [
    {
        "id": "17900000000000003",
        "parent": "root",
        "text": "Invented comment for a test \u2014 caf\u00e9 \U0001f642",
        "author": "invented_commenter_one",
        "author_id": "50000000001",
        "author_thumbnail": "https://pictures.invalid/commenter-one.jpg?signature=invented",
        "like_count": 3,
        "timestamp": 1765432100,
    },
    {
        "id": "17900000000000005",
        "parent": "17900000000000003",
        "text": "Invented reply for a test",
        "author": "invented_commenter_two",
        "author_id": "50000000002",
        "author_thumbnail": "https://pictures.invalid/commenter-two.jpg?signature=invented",
        "like_count": 0,
        "timestamp": 1765432200,
    },
]
# What the tool's files hold and no row may: the two full names, and key names that are not row keys.
NEVER_WRITTEN = ["Invented Commenter One", "Invented Commenter Two", "is_private", "is_verified", "iphone_struct",
                 "invented_extra_key", "full_name", "profile_pic_url", "likes_count", "created_at", "username", "owner",
                 "answers"]


@RAW_FILES
def test_the_thread_converts_to_the_rows_written_out_here(name):
    rows, counts = convert(read(name))
    assert_rows(rows, THREAD_ROWS)
    assert counts == {"parents": 1, "replies": 1, "unlinked_replies": 0, "without_id": 0, "dropped": 0,
                      "duplicates": 0}


@RAW_FILES
def test_the_thread_is_written_as_the_bytes_of_the_shared_rows_file(name):
    rows, _ = convert(read(name))
    assert comments_json(rows).encode("ascii") == (FIXTURES / "thread.rows.json").read_bytes()


def test_the_shared_rows_file_holds_the_rows_written_out_here():
    shared = (FIXTURES / "thread.rows.json").read_bytes()
    assert len(shared) == 595 and shared.isascii() and b"\n" not in shared and b"\r" not in shared
    assert json.loads(shared) == THREAD_ROWS


@RAW_FILES
def test_ids_parents_and_commenter_ids_of_the_thread_are_strings(name):
    rows, _ = convert(read(name))
    assert [[type(row[key]) for key in ("id", "parent", "author_id")] for row in rows] == [[str] * 3, [str] * 3]
    text = comments_json(rows)
    assert '"id": "17900000000000005", "parent": "17900000000000003"' in text
    assert '"author_id": "50000000001"' in text and '"author_id": "50000000002"' in text


@RAW_FILES
def test_nothing_but_the_nine_keys_leaves_the_thread(name):
    rows, _ = convert(read(name))
    assert all(set(row) <= set(ROW_KEYS) for row in rows)
    text = comments_json(rows)
    inputs = [(FIXTURES / raw).read_text(encoding="utf-8") for raw in ("thread.raw.json", "thread.web.raw.json")]
    for word in NEVER_WRITTEN:
        assert any(word in one for one in inputs)  # otherwise its absence below would show nothing
        assert word not in text


@RAW_FILES
@pytest.mark.parametrize("options", [{}, {"uploader_id": 50000000001}], ids=["plain", "with-uploader-id"])
def test_the_input_is_not_changed(name, options):
    raw = read(name)
    before = copy.deepcopy(raw)
    normalize_comments(raw, **options)
    assert raw == before
    assert repr(raw) == repr(before)


def test_the_uploader_of_the_thread_is_marked_and_nobody_else():
    marked_reply = {
        "id": "17900000000000005",
        "parent": "17900000000000003",
        "text": "Invented reply for a test",
        "author": "invented_commenter_two",
        "author_id": "50000000002",
        "author_is_uploader": True,
        "author_thumbnail": "https://pictures.invalid/commenter-two.jpg?signature=invented",
        "like_count": 0,
        "timestamp": 1765432200,
    }
    rows, counts = convert(read("thread.raw.json"), uploader_id=50000000002)
    assert_rows(rows, [THREAD_ROWS[0], marked_reply])
    assert list(rows[1]) == ROW_KEYS
    assert counts == tally(parents=1, replies=1)
    # thread.web.raw.json holds the commenter ids as strings; the uploader's id may come as a number or as a string.
    assert_rows(convert(read("thread.web.raw.json"), uploader_id=50000000002)[0], [THREAD_ROWS[0], marked_reply])
    assert_rows(convert(read("thread.raw.json"), uploader_id="50000000002")[0], [THREAD_ROWS[0], marked_reply])


def test_a_row_with_all_nine_keys_is_written_in_the_fixed_order_whatever_the_order_of_the_input():
    owner = {"profile_pic_url": "https://pictures.invalid/a.jpg", "pk": 7, "username": "invented_name"}
    raw = [{"answers": [], "likes_count": 2, "owner": owner, "created_at": 1700000000, "text": "t", "id": 1}]
    rows, _ = convert(raw, uploader_id="7")
    assert comments_json(rows) == (
        '[{"id": "1", "parent": "root", "text": "t", "author": "invented_name", "author_id": "7", '
        '"author_is_uploader": true, "author_thumbnail": "https://pictures.invalid/a.jpg", "like_count": 2, '
        '"timestamp": 1700000000}]')


# ---------- B. identifiers (rule 1), wherever one stands ----------

USABLE = [  # the value in the input, and the string it is written as
    pytest.param(9007199254740993, "9007199254740993", id="first-number-javascript-cannot-hold"),
    pytest.param(17900000000000007, "17900000000000007", id="number-17-digits"),
    pytest.param(18000000000000000001, "18000000000000000001", id="number-20-digits"),
    pytest.param(5, "5", id="small-number"),
    pytest.param(0, "0", id="zero"),
    pytest.param(-5, "-5", id="negative-number"),
    pytest.param("18000000000000000001", "18000000000000000001", id="digit-string"),
    pytest.param("007", "007", id="digit-string-with-leading-zeros"),
    pytest.param("invented-id_x", "invented-id_x", id="string-without-digits"),
    pytest.param("a b", "a b", id="string-with-inner-space"),
    pytest.param("ROOT", "ROOT", id="root-word-in-capitals"),
    pytest.param("roots", "roots", id="word-starting-with-root"),
]
UNUSABLE = [
    pytest.param(True, id="bool-true"),
    pytest.param(False, id="bool-false"),
    pytest.param(1.0, id="whole-float"),
    pytest.param(1.5, id="float"),
    pytest.param(None, id="none"),
    pytest.param(MISSING, id="missing-key"),
    pytest.param("", id="empty-string"),
    pytest.param("   ", id="blank-string"),
    pytest.param(" 5 ", id="padded-string"),
    pytest.param(" 5", id="string-after-space"),
    pytest.param("5 ", id="string-before-space"),
    pytest.param("\t5", id="string-after-tab"),
    pytest.param("5\n", id="string-before-line-break"),
    pytest.param("\u00a05", id="string-after-no-break-space"),
    # The reader's trim() also removes U+FEFF (comment-original.ts:24), so these are blank or padded for it.
    pytest.param("\ufeff", id="byte-order-mark-only"),
    pytest.param("\ufeff5", id="string-after-byte-order-mark"),
    pytest.param("5\ufeff", id="string-before-byte-order-mark"),
    pytest.param(" \ufeff ", id="byte-order-mark-between-spaces"),
    pytest.param("root", id="root-word"),
    pytest.param([5], id="list"),
    pytest.param({"id": 5}, id="dict"),
]
ID_OR_PK = pytest.mark.parametrize("key", ["id", "pk"], ids=["from-id", "from-pk"])


@pytest.mark.parametrize(("value", "written"), USABLE)
def test_a_usable_id_of_a_top_level_comment_is_written_as_this_string_and_links_its_reply(value, written):
    rows, counts = convert([obj(id=value, text="p", answers=[obj(id=71, text="r")])])
    assert_rows(rows, [{"id": written, "parent": "root", "text": "p"}, {"id": "71", "parent": written, "text": "r"}])
    assert counts == tally(parents=1, replies=1)


@pytest.mark.parametrize("value", UNUSABLE)
def test_a_top_level_comment_without_a_usable_id_is_written_without_id_and_its_reply_unlinked(value):
    rows, counts = convert([obj(id=value, text="p", answers=[obj(id=71, text="r")])])
    assert_rows(rows, [{"parent": "root", "text": "p"}, {"id": "71", "text": "r"}])
    assert counts == tally(parents=1, replies=1, unlinked_replies=1, without_id=1)


@pytest.mark.parametrize(("value", "written"), USABLE)
def test_a_usable_id_of_a_reply_is_written_as_this_string(value, written):
    rows, counts = convert([obj(id=81, text="p", answers=[obj(id=value, text="r")])])
    assert_rows(rows, [{"id": "81", "parent": "root", "text": "p"}, {"id": written, "parent": "81", "text": "r"}])
    assert counts == tally(parents=1, replies=1)


@pytest.mark.parametrize("value", UNUSABLE)
def test_a_reply_without_a_usable_id_is_written_without_id_and_stays_linked(value):
    rows, counts = convert([obj(id=81, text="p", answers=[obj(id=value, text="r")])])
    assert_rows(rows, [{"id": "81", "parent": "root", "text": "p"}, {"parent": "81", "text": "r"}])
    assert counts == tally(parents=1, replies=1, without_id=1)


@ID_OR_PK
@pytest.mark.parametrize(("value", "written"), USABLE)
def test_a_usable_commenter_id_is_written_as_this_string(key, value, written):
    assert_rows(converted_thread(owner={key: value}), thread_rows(author_id=written))


@pytest.mark.parametrize("value", UNUSABLE)
def test_an_unusable_commenter_id_is_left_out_or_replaced_by_pk(value):
    assert_rows(converted_thread(owner=obj(id=value)), thread_rows())
    assert_rows(converted_thread(owner=obj(pk=value)), thread_rows())
    assert_rows(converted_thread(owner=obj(id=value, pk=value)), thread_rows())
    assert_rows(converted_thread(owner=obj(id=value, pk=7)), thread_rows(author_id="7"))
    assert_rows(converted_thread(owner=obj(id=7, pk=value)), thread_rows(author_id="7"))


def test_the_commenter_id_prefers_id_over_pk_even_when_the_id_is_zero():
    assert_rows(converted_thread(owner={"pk": 7, "id": 8}), thread_rows(author_id="8"))
    assert_rows(converted_thread(owner={"pk": 7, "id": 0}), thread_rows(author_id="0"))


# ---------- C. replies ----------

NO_TEXT = pytest.mark.parametrize("text", [None, 5, ["t"], {"text": "t"}, True, MISSING],
                                  ids=["none", "number", "list", "dict", "bool", "missing-key"])


@NO_TEXT
def test_the_reply_of_a_parent_without_text_is_written_unlinked(text):
    rows, counts = convert([obj(id=1, text=text, answers=[obj(id=2, text="r")])])
    assert_rows(rows, [{"id": "2", "text": "r"}])
    assert counts == tally(replies=1, unlinked_replies=1, dropped=1)


@NO_TEXT
def test_a_reply_without_text_is_dropped_and_the_next_one_is_still_written(text):
    rows, counts = convert([obj(id=1, text="p", answers=[obj(id=2, text=text), obj(id=3, text="r")])])
    assert_rows(rows, [{"id": "1", "parent": "root", "text": "p"}, {"id": "3", "parent": "1", "text": "r"}])
    assert counts == tally(parents=1, replies=1, dropped=1)


@pytest.mark.parametrize("answers", [MISSING, None, []], ids=["missing-key", "none", "empty-list"])
def test_without_answers_there_are_no_replies_and_nothing_is_counted(answers):
    rows, counts = convert([obj(id=1, text="p", answers=answers)])
    assert_rows(rows, [{"id": "1", "parent": "root", "text": "p"}])
    assert counts == tally(parents=1)


NOT_A_LIST = [
    pytest.param({"id": 2, "text": "r"}, id="dict"),
    pytest.param({}, id="empty-dict"),
    pytest.param("some text", id="string"),
    pytest.param("", id="empty-string"),
    pytest.param(7, id="number"),
    pytest.param(0, id="zero"),
    pytest.param(1.5, id="float"),
    pytest.param(True, id="bool-true"),
    pytest.param(False, id="bool-false"),
    pytest.param(({"id": 2, "text": "r"},), id="tuple"),
]


@pytest.mark.parametrize("answers", NOT_A_LIST)
def test_answers_that_are_not_a_list_give_no_replies_and_count_once_as_dropped(answers):
    rows, counts = convert([obj(id=1, text="p", answers=answers)])
    assert_rows(rows, [{"id": "1", "parent": "root", "text": "p"}])
    assert counts == tally(parents=1, dropped=1)


@pytest.mark.parametrize("answers", NOT_A_LIST)
def test_answers_that_are_not_a_list_count_also_when_their_comment_is_not_written(answers):
    rows, counts = convert([obj(id=1, text="p"), obj(id=1, text="second copy", answers=answers),
                            obj(id=2, text=None, answers=answers)])
    assert_rows(rows, [{"id": "1", "parent": "root", "text": "p"}])
    assert counts == tally(parents=1, dropped=3, duplicates=1)


@pytest.mark.parametrize("element", [None, 5, "r", [{"id": 3, "text": "r"}], True, 1.5],
                         ids=["none", "number", "string", "list-holding-a-reply", "bool", "float"])
def test_an_element_of_answers_that_is_not_an_object_is_dropped(element):
    rows, counts = convert([obj(id=1, text="p", answers=[element, obj(id=2, text="r")])])
    assert_rows(rows, [{"id": "1", "parent": "root", "text": "p"}, {"id": "2", "parent": "1", "text": "r"}])
    assert counts == tally(parents=1, replies=1, dropped=1)


def test_the_answers_of_a_reply_are_never_written_and_each_counts_as_dropped():
    deeper = [obj(id=3, text="a"), obj(id=4, text="b")]
    rows, counts = convert([obj(id=1, text="p", answers=[obj(id=2, text="r", answers=deeper)]),
                            obj(id=3, text="an id from the deeper level, never written before")])
    assert_rows(rows, [{"id": "1", "parent": "root", "text": "p"}, {"id": "2", "parent": "1", "text": "r"},
                       {"id": "3", "parent": "root", "text": "an id from the deeper level, never written before"}])
    assert counts == tally(parents=2, replies=1, dropped=2)


OWN_ANSWERS = [  # a reply's own answers, and how many are dropped
    pytest.param(MISSING, 0, id="missing-key"),
    pytest.param(None, 0, id="none"),
    pytest.param([], 0, id="empty-list"),
    pytest.param([{"id": 3, "text": "a"}], 1, id="list-of-one"),
    pytest.param([{"id": 3, "text": "a"}, None, 5], 3, id="list-of-three-kinds"),
    pytest.param([{"id": 3, "text": "a", "answers": [{"id": 4, "text": "b"}, {"id": 5, "text": "c"}]}], 1,
                 id="list-of-one-with-a-further-level"),
    pytest.param({"id": 3, "text": "a"}, 1, id="dict"),
    pytest.param({}, 1, id="empty-dict"),
    pytest.param("some text", 1, id="string"),
    pytest.param("", 1, id="empty-string"),
    pytest.param(7, 1, id="number"),
    pytest.param(0, 1, id="zero"),
    pytest.param(True, 1, id="bool-true"),
    pytest.param(False, 1, id="bool-false"),
    pytest.param(({"id": 3, "text": "a"}, {"id": 4, "text": "b"}), 1, id="tuple-of-two"),
]


@pytest.mark.parametrize(("own", "dropped"), OWN_ANSWERS)
def test_the_own_answers_of_a_reply_count_as_dropped(own, dropped):
    rows, counts = convert([obj(id=1, text="p", answers=[obj(id=2, text="r", answers=own)])])
    assert_rows(rows, [{"id": "1", "parent": "root", "text": "p"}, {"id": "2", "parent": "1", "text": "r"}])
    assert counts == tally(parents=1, replies=1, dropped=dropped)


def test_the_own_answers_of_a_reply_count_also_when_the_reply_is_not_written():
    deeper = [obj(id=8, text="a"), obj(id=9, text="b")]
    rows, counts = convert([obj(id=1, text="p", answers=[obj(id=2, text=None, answers=deeper),
                                                         obj(id=1, text="the id of its parent", answers=deeper)])])
    assert_rows(rows, [{"id": "1", "parent": "root", "text": "p"}])
    assert counts == tally(parents=1, dropped=1 + 2 + 2, duplicates=1)


def test_every_parent_is_followed_at_once_by_its_replies_in_the_order_of_the_file():
    # Neither the ids nor the times are in any sorted order.
    raw = [
        obj(id=40, created_at=400, text="first parent", answers=[
            obj(id=30, created_at=100, text="its first reply"), obj(id=60, created_at=50, text="its second reply")]),
        obj(id=10, created_at=900, text="second parent", answers=[
            obj(id=50, created_at=700, text="its first reply"), obj(id=20, created_at=800, text="its second reply")]),
    ]
    rows, counts = convert(raw)
    assert_rows(rows, [
        {"id": "40", "parent": "root", "text": "first parent", "timestamp": 400},
        {"id": "30", "parent": "40", "text": "its first reply", "timestamp": 100},
        {"id": "60", "parent": "40", "text": "its second reply", "timestamp": 50},
        {"id": "10", "parent": "root", "text": "second parent", "timestamp": 900},
        {"id": "50", "parent": "10", "text": "its first reply", "timestamp": 700},
        {"id": "20", "parent": "10", "text": "its second reply", "timestamp": 800},
    ])
    assert counts == tally(parents=2, replies=4)


def test_a_parent_key_in_the_input_never_links_a_reply():
    rows, counts = convert([obj(text="p", parent="1", answers=[obj(id=2, text="r", parent="1")]),
                            obj(id=1, text="another parent")])
    assert_rows(rows, [{"parent": "root", "text": "p"}, {"id": "2", "text": "r"},
                       {"id": "1", "parent": "root", "text": "another parent"}])
    assert counts == tally(parents=2, replies=1, unlinked_replies=1, without_id=1)


def test_a_reply_is_never_linked_to_the_comment_before_its_own_parent():
    rows, counts = convert([obj(id=1, text="first parent", answers=[obj(id=2, text="its reply")]),
                            obj(text="parent without id", answers=[obj(id=3, text="r")]),
                            obj(id=4, text=None, answers=[obj(id=5, text="r")])])
    assert_rows(rows, [{"id": "1", "parent": "root", "text": "first parent"},
                       {"id": "2", "parent": "1", "text": "its reply"}, {"parent": "root", "text": "parent without id"},
                       {"id": "3", "text": "r"}, {"id": "5", "text": "r"}])
    assert counts == tally(parents=2, replies=3, unlinked_replies=2, without_id=1, dropped=1)


# ---------- D. duplicates ----------

@pytest.mark.parametrize(("first", "second"), [(5, "5"), ("5", 5), (5, 5), ("5", "5")],
                         ids=["number-then-string", "string-then-number", "number-twice", "string-twice"])
def test_the_second_top_level_copy_of_an_id_is_left_out_and_its_new_reply_links_to_the_first(first, second):
    rows, counts = convert([obj(id=first, text="first copy"),
                            obj(id=second, text="second copy", answers=[obj(id=6, text="new reply")])])
    assert_rows(rows, [{"id": "5", "parent": "root", "text": "first copy"},
                       {"id": "6", "parent": "5", "text": "new reply"}])
    assert counts == tally(parents=1, replies=1, duplicates=1)


def test_a_reply_repeated_under_the_second_copy_is_a_duplicate_too():
    rows, counts = convert([
        obj(id=5, text="first copy", answers=[obj(id=6, text="reply")]),
        obj(id="5", text="second copy", answers=[obj(id="6", text="reply again"), obj(id=7, text="new reply")]),
    ])
    assert_rows(rows, [{"id": "5", "parent": "root", "text": "first copy"}, {"id": "6", "parent": "5", "text": "reply"},
                       {"id": "7", "parent": "5", "text": "new reply"}])
    assert counts == tally(parents=1, replies=2, duplicates=2)


@pytest.mark.parametrize(("first", "second"), [(2, "2"), ("2", 2), (2, 2)],
                         ids=["number-then-string", "string-then-number", "number-twice"])
def test_the_second_reply_with_one_id_is_left_out(first, second):
    rows, counts = convert([obj(id=1, text="p", answers=[obj(id=first, text="first"), obj(id=second, text="second")])])
    assert_rows(rows, [{"id": "1", "parent": "root", "text": "p"}, {"id": "2", "parent": "1", "text": "first"}])
    assert counts == tally(parents=1, replies=1, duplicates=1)


def test_a_reply_id_already_written_under_another_parent_is_left_out():
    rows, counts = convert([obj(id=1, text="first parent", answers=[obj(id=3, text="first")]),
                            obj(id=2, text="second parent", answers=[obj(id=3, text="second")])])
    assert_rows(rows, [{"id": "1", "parent": "root", "text": "first parent"},
                       {"id": "3", "parent": "1", "text": "first"},
                       {"id": "2", "parent": "root", "text": "second parent"}])
    assert counts == tally(parents=2, replies=1, duplicates=1)


def test_a_top_level_entry_with_the_id_of_an_earlier_reply_is_left_out_and_its_reply_links_to_that_row():
    rows, counts = convert([obj(id=1, text="p", answers=[obj(id=2, text="reply")]),
                            obj(id="2", text="the reply again, at the top", answers=[obj(id=3, text="its reply")])])
    assert_rows(rows, [{"id": "1", "parent": "root", "text": "p"}, {"id": "2", "parent": "1", "text": "reply"},
                       {"id": "3", "parent": "2", "text": "its reply"}])
    assert counts == tally(parents=1, replies=2, duplicates=1)


def test_a_reply_with_the_id_of_an_earlier_top_level_entry_is_left_out():
    rows, counts = convert([obj(id=1, text="first parent", answers=[obj(id=1, text="the id of its own parent")]),
                            obj(id=2, text="second parent", answers=[obj(id="1", text="the id of the first parent")])])
    assert_rows(rows, [{"id": "1", "parent": "root", "text": "first parent"},
                       {"id": "2", "parent": "root", "text": "second parent"}])
    assert counts == tally(parents=2, duplicates=2)


def test_ids_that_differ_in_case_in_a_leading_zero_or_in_a_sign_are_different_ids():
    rows, counts = convert([obj(id="ab", text="a"), obj(id="AB", text="b"), obj(id=7, text="c"), obj(id="07", text="d"),
                            obj(id=-7, text="e")])
    assert [row["id"] for row in rows] == ["ab", "AB", "7", "07", "-7"]
    assert counts == tally(parents=5)


def test_rows_without_ids_are_never_duplicates():
    rows, counts = convert([obj(text="same"), obj(id=None, text="same"), obj(id="", text="same"),
                            obj(id=1, text="p", answers=[obj(text="same"), obj(id=None, text="same")])])
    assert_rows(rows, [{"parent": "root", "text": "same"}, {"parent": "root", "text": "same"},
                       {"parent": "root", "text": "same"}, {"id": "1", "parent": "root", "text": "p"},
                       {"parent": "1", "text": "same"}, {"parent": "1", "text": "same"}])
    assert counts == tally(parents=4, replies=2, without_id=5)


def test_an_id_that_was_never_written_makes_no_duplicate():
    rows, counts = convert([obj(id=5, text=None), obj(id=5, text="written"),
                            obj(id=6, text="p", answers=[obj(id=7, text=None), obj(id=7, text="written reply")])])
    assert_rows(rows, [{"id": "5", "parent": "root", "text": "written"}, {"id": "6", "parent": "root", "text": "p"},
                       {"id": "7", "parent": "6", "text": "written reply"}])
    assert counts == tally(parents=2, replies=1, dropped=2)


def test_an_entry_without_text_is_dropped_not_a_duplicate_even_when_its_id_is_written():
    rows, counts = convert([obj(id=5, text="written"), obj(id=5, text=None),
                            obj(id=6, text="p", answers=[obj(id=5, text=None)])])
    assert_rows(rows, [{"id": "5", "parent": "root", "text": "written"}, {"id": "6", "parent": "root", "text": "p"}])
    assert counts == tally(parents=2, dropped=2)


def test_an_entry_without_text_and_without_id_counts_only_as_dropped():
    rows, counts = convert([obj(text=None), obj(id=1, text="p", answers=[obj(text=None)])])
    assert_rows(rows, [{"id": "1", "parent": "root", "text": "p"}])
    assert counts == tally(parents=1, dropped=2)


def test_the_reply_of_an_entry_without_text_links_to_a_written_row_with_that_id():
    rows, counts = convert([obj(id=5, text="written"), obj(id="5", text=None, answers=[obj(id=6, text="reply")])])
    assert_rows(rows, [{"id": "5", "parent": "root", "text": "written"}, {"id": "6", "parent": "5", "text": "reply"}])
    assert counts == tally(parents=1, replies=1, dropped=1)


def test_a_reply_is_not_linked_to_a_row_that_is_written_only_later():
    rows, counts = convert([obj(id=5, text=None, answers=[obj(id=6, text="reply")]), obj(id=5, text="written later")])
    assert_rows(rows, [{"id": "6", "text": "reply"}, {"id": "5", "parent": "root", "text": "written later"}])
    assert counts == tally(parents=1, replies=1, unlinked_replies=1, dropped=1)


def test_a_reply_with_the_id_of_its_unwritten_parent_is_not_its_own_parent():
    rows, counts = convert([obj(id=5, text=None, answers=[obj(id=5, text="first"), obj(id=6, text="second")])])
    assert_rows(rows, [{"id": "5", "text": "first"}, {"id": "6", "parent": "5", "text": "second"}])
    assert counts == tally(replies=2, unlinked_replies=1, dropped=1)


# ---------- E. fields ----------

@NO_TEXT
def test_an_entry_whose_text_is_not_a_string_is_dropped(text):
    rows, counts = convert([obj(id=1, text=text, owner={"id": 7, "username": "invented_name"}, likes_count=3)])
    assert rows == []
    assert counts == tally(dropped=1)


class TextOnceThenObject(dict):
    """An entry whose `text` is a string on the first read and an object of private keys on every later read."""

    def __init__(self, *args, **keys):
        super().__init__(*args, **keys)
        self.text_reads = 0

    def _read(self, key, value):
        if key != "text":
            return value
        self.text_reads += 1
        return value if self.text_reads == 1 else {"full_name": "Invented Private Name", "secret": "invented-secret"}

    def __getitem__(self, key):
        return self._read(key, super().__getitem__(key))

    def get(self, key, default=None):
        return self._read(key, super().get(key, default))


def test_the_text_is_read_once_and_the_value_checked_is_the_value_written():
    entry = TextOnceThenObject(id=1, text="t")
    rows, counts = normalize_comments([entry])
    assert entry.text_reads == 1
    assert_rows(rows, [{"id": "1", "parent": "root", "text": "t"}])
    assert counts == tally(parents=1)
    assert "invented-secret" not in comments_json(rows)


@pytest.mark.parametrize("text", [
    pytest.param("", id="empty"),
    pytest.param("   ", id="blank"),
    pytest.param("  padded  ", id="padded"),
    pytest.param("first line\nsecond line\r\n", id="line-breaks"),
    pytest.param("x" * 20000, id="long"),
    pytest.param("e\u0301", id="letter-and-combining-mark"),
    pytest.param("caf\u00e9 \U0001f642", id="accented-letter-and-emoji"),
    pytest.param("half \ud83c pair", id="half-an-emoji-pair"),
    pytest.param("<b>&amp;</b>", id="markup"),
])
def test_the_text_is_written_unchanged(text):
    rows, counts = convert([obj(id=1, text=text, answers=[obj(id=2, text=text)])])
    assert_rows(rows, [{"id": "1", "parent": "root", "text": text}, {"id": "2", "parent": "1", "text": text}])
    assert counts == tally(parents=1, replies=1)


@pytest.mark.parametrize("owner", [MISSING, None, "invented_name", 5, ["invented_name"], True, {}],
                         ids=["missing-key", "none", "string", "number", "list", "bool", "empty-dict"])
def test_without_an_owner_object_no_commenter_key_is_written(owner):
    rows, _ = convert(thread(owner=owner), uploader_id=5)
    assert_rows(rows, thread_rows())


@pytest.mark.parametrize("username", ["invented_name", "  Padded Name  ", "MixedCase.Name", "x", "\u00e9l\u00e8ve"],
                         ids=["plain", "padded", "mixed-case", "one-letter", "accented"])
def test_a_user_name_with_a_visible_character_is_written_unchanged(username):
    assert_rows(converted_thread(owner={"username": username}), thread_rows(author=username))


@pytest.mark.parametrize("username", ["", "   ", "\t\n", "\u00a0", None, 5, True, ["invented_name"], MISSING],
                         ids=["empty", "spaces", "tab-and-line-break", "no-break-space", "none", "number", "bool",
                              "list", "missing-key"])
def test_a_blank_or_non_string_user_name_is_left_out(username):
    assert_rows(converted_thread(owner=obj(username=username, id=7)), thread_rows(author_id="7"))


THE_UPLOADER = [  # the uploader's id as given, the commenter's id in the file, the commenter id written
    pytest.param(5, 5, "5", id="number-and-number"),
    pytest.param(5, "5", "5", id="number-and-string"),
    pytest.param("5", 5, "5", id="string-and-number"),
    pytest.param("5", "5", "5", id="string-and-string"),
    pytest.param(0, 0, "0", id="zero"),
    pytest.param(-5, "-5", "-5", id="negative-number-and-string"),
    pytest.param("18000000000000000001", 18000000000000000001, "18000000000000000001",
                 id="string-and-number-of-20-digits"),
    pytest.param(9007199254740993, 9007199254740993, "9007199254740993", id="first-number-javascript-cannot-hold"),
]
NOT_THE_UPLOADER = [  # the same three columns; None in the third: no commenter id is written
    pytest.param(6, 5, "5", id="another-number"),
    pytest.param("6", 5, "5", id="another-string"),
    pytest.param(5, 55, "55", id="a-shorter-number"),
    pytest.param(55, 5, "5", id="a-longer-number"),
    pytest.param(-5, 5, "5", id="the-same-digits-with-a-sign"),
    pytest.param("05", 5, "5", id="the-same-digits-after-a-zero"),
    pytest.param(9007199254740993, 9007199254740992, "9007199254740992", id="neighbour-of-a-large-number"),
    pytest.param(True, 1, "1", id="bool-true-and-one"),
    pytest.param(True, "True", "True", id="bool-true-and-its-printed-form"),
    pytest.param(True, True, None, id="bool-true-twice"),
    pytest.param(False, 0, "0", id="bool-false-and-zero"),
    pytest.param(1.0, 1, "1", id="whole-float-and-number"),
    pytest.param(1.0, "1.0", "1.0", id="whole-float-and-its-printed-form"),
    pytest.param(1.0, 1.0, None, id="whole-float-twice"),
    pytest.param(1.5, "1.5", "1.5", id="float-and-its-printed-form"),
    pytest.param(None, "None", "None", id="none-and-its-printed-form"),
    pytest.param(None, None, None, id="none-twice"),
    pytest.param(None, MISSING, None, id="none-and-no-commenter-id"),
    pytest.param("", "", None, id="empty-string-twice"),
    pytest.param("   ", "   ", None, id="blank-string-twice"),
    pytest.param(" 5 ", 5, "5", id="padded-string-and-number"),
    pytest.param(" 5 ", "5", "5", id="padded-string-and-trimmed-string"),
    pytest.param(" 5 ", " 5 ", None, id="padded-string-twice"),
    pytest.param("root", "root", None, id="root-word-twice"),
    pytest.param([5], 5, "5", id="list-and-its-element"),
    pytest.param([5], "[5]", "[5]", id="list-and-its-printed-form"),
    pytest.param({"id": 5}, 5, "5", id="dict-and-its-value"),
]


@ID_OR_PK
@pytest.mark.parametrize(("uploader", "commenter", "written"), THE_UPLOADER)
def test_the_uploader_is_marked_when_the_two_ids_are_one_identifier(key, uploader, commenter, written):
    rows, counts = convert(thread(owner={key: commenter}), uploader_id=uploader)
    assert_rows(rows, thread_rows(author_id=written, author_is_uploader=True))
    assert counts == tally(parents=1, replies=1)


@ID_OR_PK
@pytest.mark.parametrize(("uploader", "commenter", "written"), NOT_THE_UPLOADER)
def test_nobody_is_marked_when_the_uploader_id_is_unusable_or_another_identifier(key, uploader, commenter, written):
    rows, counts = convert(thread(owner=obj(**{key: commenter})), uploader_id=uploader)
    assert_rows(rows, thread_rows() if written is None else thread_rows(author_id=written))
    assert counts == tally(parents=1, replies=1)


@pytest.mark.parametrize("owner", [MISSING, {}, {"id": None}, {"id": "None"}, {"id": 5}, {"username": "invented_name"}],
                         ids=["no-owner", "empty-owner", "commenter-id-none", "commenter-id-the-word-none",
                              "commenter-id-number", "user-name-only"])
def test_without_an_uploader_id_nobody_is_marked(owner):
    for rows, _ in (convert(thread(owner=owner)), convert(thread(owner=owner), uploader_id=None)):
        assert all("author_is_uploader" not in row for row in rows)


def test_the_uploader_is_compared_with_the_commenter_id_that_is_written_and_with_nothing_else():
    assert_rows(convert(thread(owner={"pk": 7, "id": 8}), uploader_id=7)[0], thread_rows(author_id="8"))
    assert_rows(convert(thread(owner={"pk": 7, "id": None}), uploader_id=7)[0],
                thread_rows(author_id="7", author_is_uploader=True))
    assert_rows(convert(thread(owner={"username": "5"}), uploader_id="5")[0], thread_rows(author="5"))
    assert_rows(convert(thread(), uploader_id=1)[0], thread_rows())  # 1 is the comment's id, not a commenter's


def test_only_the_rows_of_the_uploader_are_marked_and_never_with_false():
    raw = [obj(id=1, text="p", owner={"id": 7}, answers=[obj(id=2, text="r", owner={"id": 8}),
                                                         obj(id=3, text="r", owner={"id": 7})])]
    rows, _ = convert(raw, uploader_id=8)
    assert_rows(rows, [{"id": "1", "parent": "root", "text": "p", "author_id": "7"},
                       {"id": "2", "parent": "1", "text": "r", "author_id": "8", "author_is_uploader": True},
                       {"id": "3", "parent": "1", "text": "r", "author_id": "7"}])
    text = comments_json(rows)
    assert text.count("author_is_uploader") == 1 and '"author_is_uploader": true' in text and "false" not in text


LARGE = "https://pictures.invalid/large.jpg?signature=invented&size=large#top"
PLAIN = "https://pictures.invalid/plain.jpg?signature=invented"
NOT_A_WEB_ADDRESS = [
    pytest.param("javascript:invented()", id="script-address"),
    pytest.param("/invented/folder/picture.jpg", id="local-path"),
    pytest.param("file:///invented/folder/picture.jpg", id="file-address"),
    pytest.param("data:image/png;base64,AAAA", id="data-address"),
    pytest.param("ftp://pictures.invalid/a.jpg", id="another-scheme"),
    pytest.param("//pictures.invalid/a.jpg", id="no-scheme"),
    pytest.param("pictures.invalid/a.jpg?next=https://pictures.invalid/", id="web-address-only-inside"),
    pytest.param("httpsx://pictures.invalid/a.jpg", id="longer-scheme-word"),
    pytest.param("http:/pictures.invalid/a.jpg", id="one-slash"),
    pytest.param("HTTPS://pictures.invalid/a.jpg", id="scheme-in-capitals"),
    pytest.param(" https://pictures.invalid/a.jpg", id="padded-address"),
    pytest.param("", id="empty-string"),
    pytest.param(5, id="number"),
    pytest.param(None, id="none"),
    pytest.param(True, id="bool"),
    pytest.param(["https://pictures.invalid/a.jpg"], id="list-holding-an-address"),
    pytest.param({"url": "https://pictures.invalid/a.jpg"}, id="dict-holding-an-address"),
    pytest.param(MISSING, id="missing-key"),
]


def test_the_larger_picture_address_is_preferred_and_written_with_its_query_part():
    assert_rows(converted_thread(owner={"profile_pic_url": PLAIN, "profile_pic_url_hd": LARGE}),
                thread_rows(author_thumbnail=LARGE))
    assert_rows(converted_thread(owner={"profile_pic_url_hd": LARGE}), thread_rows(author_thumbnail=LARGE))


def test_the_plain_picture_address_is_the_fallback_and_written_with_its_query_part():
    assert_rows(converted_thread(owner={"profile_pic_url": PLAIN}), thread_rows(author_thumbnail=PLAIN))


@pytest.mark.parametrize("key", ["profile_pic_url_hd", "profile_pic_url"], ids=["larger-picture", "plain-picture"])
def test_an_address_without_the_s_is_a_web_address_too(key):
    address = "http://pictures.invalid/a.jpg?signature=invented"
    assert_rows(converted_thread(owner={key: address}), thread_rows(author_thumbnail=address))


@pytest.mark.parametrize("address", NOT_A_WEB_ADDRESS)
def test_a_picture_address_that_is_not_a_web_address_is_left_out_and_the_other_one_still_counts(address):
    assert_rows(converted_thread(owner=obj(profile_pic_url_hd=address)), thread_rows())
    assert_rows(converted_thread(owner=obj(profile_pic_url=address)), thread_rows())
    assert_rows(converted_thread(owner=obj(profile_pic_url_hd=address, profile_pic_url=address)), thread_rows())
    assert_rows(converted_thread(owner=obj(profile_pic_url_hd=address, profile_pic_url=PLAIN)),
                thread_rows(author_thumbnail=PLAIN))
    assert_rows(converted_thread(owner=obj(profile_pic_url_hd=LARGE, profile_pic_url=address)),
                thread_rows(author_thumbnail=LARGE))


@pytest.mark.parametrize("likes", [0, 3, 18000000000000000001], ids=["zero", "small-number", "number-20-digits"])
def test_a_like_count_that_is_a_whole_number_from_zero_is_written(likes):
    assert_rows(converted_thread(likes_count=likes), thread_rows(like_count=likes))


@pytest.mark.parametrize("likes", [None, -1, True, False, 2.0, "3", [3], {"count": 3}, MISSING],
                         ids=["none", "negative", "bool-true", "bool-false", "whole-float", "digit-string", "list",
                              "dict", "missing-key"])
def test_any_other_like_count_is_left_out(likes):
    assert_rows(converted_thread(likes_count=likes), thread_rows())


@pytest.mark.parametrize("created", [1, 1765432100, LATEST_TIMESTAMP],
                         ids=["first-second", "a-time-in-seconds", "first-second-of-2100"])
def test_a_creation_time_in_seconds_up_to_2100_is_written(created):
    assert_rows(converted_thread(created_at=created), thread_rows(timestamp=created))


@pytest.mark.parametrize("created", [True, False, 1765432100.0, 1.5, 0, -1, 1765432100000, LATEST_TIMESTAMP + 1, None,
                                     "1765432100", [1765432100], MISSING],
                         ids=["bool-true", "bool-false", "whole-float", "float", "zero", "negative", "milliseconds",
                              "second-second-of-2100", "none", "digit-string", "list", "missing-key"])
def test_any_other_creation_time_is_left_out(created):
    assert_rows(converted_thread(created_at=created), thread_rows())


def test_nothing_is_taken_from_inside_the_commenters_whole_record():
    record = {"pk": 7, "id": 7, "username": "invented_name", "full_name": "Invented Full Name", "is_private": True,
              "profile_pic_url": PLAIN, "profile_pic_url_hd": LARGE}
    rows, _ = convert(thread(owner={"iphone_struct": record}), uploader_id=7)
    assert_rows(rows, thread_rows())


def test_unknown_keys_and_the_apps_own_key_names_in_the_input_are_never_copied():
    unknown = {"invented_extra_key": "invented", "full_name": "Invented Full Name", "is_private": False,
               "is_verified": True}
    row_shaped = {"parent": "77", "author": "invented_name", "author_id": "7", "author_is_uploader": True,
                  "author_thumbnail": PLAIN, "like_count": 3, "timestamp": 1765432100}
    rows, _ = convert(thread(owner=dict(unknown), **unknown, **row_shaped), uploader_id=7)
    assert_rows(rows, thread_rows())


# ---------- F. the top level ----------

MARKER = "invented-marker-9d3f"


@pytest.mark.parametrize("raw", [
    pytest.param({"comments": [{"id": 1, "text": MARKER}]}, id="dict-holding-a-list"),
    pytest.param({}, id="empty-dict"),
    pytest.param(None, id="none"),
    pytest.param(MARKER, id="string"),
    pytest.param(json.dumps([{"id": 1, "text": MARKER}]), id="string-of-json"),
    pytest.param(5, id="number"),
    pytest.param(1.5, id="float"),
    pytest.param(True, id="bool"),
    pytest.param(({"id": 1, "text": MARKER},), id="tuple"),
])
@pytest.mark.parametrize("options", [{}, {"uploader_id": MARKER}], ids=["plain", "with-uploader-id"])
def test_anything_but_a_list_is_refused_with_the_fixed_message_that_holds_no_data(raw, options):
    with pytest.raises(ValueError) as caught:
        normalize_comments(raw, **options)
    error = caught.value
    assert type(error) is ValueError
    assert error.args == ("comments are not a list",) and str(error) == "comments are not a list"
    assert MARKER not in str(error) and MARKER not in repr(error)
    assert error.__cause__ is None and error.__context__ is None and not hasattr(error, "__notes__")


def test_an_empty_list_gives_no_rows_and_counts_of_zero():
    assert convert([]) == ([], {"parents": 0, "replies": 0, "unlinked_replies": 0, "without_id": 0, "dropped": 0,
                                "duplicates": 0})


@pytest.mark.parametrize("element", [None, 5, "t", [{"id": 1, "text": "t"}], True, 1.5],
                         ids=["none", "number", "string", "list-holding-a-comment", "bool", "float"])
def test_a_top_level_element_that_is_not_an_object_is_dropped(element):
    rows, counts = convert([element, obj(id=2, text="kept")])
    assert_rows(rows, [{"id": "2", "parent": "root", "text": "kept"}])
    assert counts == tally(parents=1, dropped=1)


def test_every_top_level_element_that_is_not_an_object_counts_once():
    assert convert([None, 5, "t", [{"id": 1, "text": "t"}]]) == ([], tally(dropped=4))


# ---------- G. comments_json (rule 3) ----------

def test_the_written_text_is_one_ascii_line_that_parses_back_to_the_rows():
    rows, _ = convert(read("thread.raw.json"))
    text = comments_json(rows)
    assert type(text) is str and text.isascii()
    assert "\n" not in text and "\r" not in text and len(text.splitlines()) == 1
    assert json.loads(text) == rows


def test_the_written_text_of_small_rows_is_exactly_this():
    assert comments_json([]) == "[]"
    assert comments_json([{"text": "a"}, {"text": "b"}]) == '[{"text": "a"}, {"text": "b"}]'
    assert comments_json([{"text": "a", "id": "1"}]) == '[{"text": "a", "id": "1"}]'  # the keys stay as they come
    assert comments_json([{"id": "5", "parent": "root", "text": "t", "author_is_uploader": True, "like_count": 0}]) == (
        '[{"id": "5", "parent": "root", "text": "t", "author_is_uploader": true, "like_count": 0}]')


def test_a_letter_outside_ascii_is_written_as_an_escape():
    text = comments_json([{"id": "1", "parent": "root", "text": "caf\u00e9 \U0001f642"}])
    assert text == '[{"id": "1", "parent": "root", "text": "caf\\u00e9 \\ud83d\\ude42"}]'
    assert "\u00e9" not in text and "\U0001f642" not in text


def test_half_an_emoji_pair_survives_and_the_text_can_be_stored_as_utf8():
    rows, _ = convert([obj(id=1, text="half \ud83c pair")])
    text = comments_json(rows)
    assert text == '[{"id": "1", "parent": "root", "text": "half \\ud83c pair"}]'
    assert text.encode("utf-8") == text.encode("ascii")
    assert json.loads(text) == [{"id": "1", "parent": "root", "text": "half \ud83c pair"}]


def test_line_breaks_inside_a_text_do_not_break_the_line():
    rows = [{"text": "first\nsecond\r\nthird\u2028fourth\u0085fifth"}]
    text = comments_json(rows)
    assert "\n" not in text and "\r" not in text and len(text.splitlines()) == 1
    assert json.loads(text) == rows


def test_writing_does_not_change_the_rows():
    rows, _ = convert(read("thread.raw.json"), uploader_id=50000000001)
    before = copy.deepcopy(rows)
    comments_json(rows)
    assert rows == before and repr(rows) == repr(before)


# ---------- H. reported_comment_count (rule 4) ----------

# The tool sets node.edge_media_to_parent_comment itself, and a missing count becomes 0 there
# (instaloader/structures.py:316-319 at v4.16.1; the format study of 16 December 2026, section 5.1).
TOOLS_OWN_ZERO = {"count": 0, "edges": []}
WHOLE_FILE = {
    "instaloader": {"node_type": "Post", "version": "4.16.1"},
    "node": {
        "__typename": "GraphImage",
        "code": "C0INVENTED1",
        "comment_count": 2,
        "edge_media_to_parent_comment": {"count": 2, "edges": []},
        "id": "3000000000000000001",
        "owner": {"full_name": "Invented Profile", "id": "50000000000", "username": "invented_profile"},
        "shortcode": "C0INVENTED1",
    },
}


@pytest.mark.parametrize(("metadata", "expected"), [
    pytest.param({"node": {"comment_count": 2}}, 2, id="count-of-two"),
    pytest.param({"node": {"comment_count": 0}}, 0, id="count-of-zero"),
    pytest.param({"node": {"comment_count": 12345}}, 12345, id="larger-count"),
    pytest.param(WHOLE_FILE, 2, id="whole-metadata-file"),
    pytest.param({"node": {"comment_count": 2, "edge_media_to_parent_comment": {"count": 7, "edges": []},
                           "edge_media_to_comment": {"count": 4}, "comments": 5,
                           "iphone_struct": {"comment_count": 3}}}, 2, id="raw-count-beside-all-the-other-counts"),
    pytest.param({"node": {"edge_media_to_parent_comment": TOOLS_OWN_ZERO}}, None, id="only-the-tools-own-zero"),
    pytest.param({"node": {"edge_media_to_parent_comment": {"count": 7, "edges": []}}}, None,
                 id="only-the-tools-own-seven"),
    pytest.param({"node": {"comment_count": None, "edge_media_to_parent_comment": TOOLS_OWN_ZERO}}, None,
                 id="count-none-beside-the-tools-own-zero"),
    pytest.param({"node": {"edge_media_to_comment": {"count": 4}}}, None, id="only-the-older-count"),
    pytest.param({"node": {"comments": 5}}, None, id="only-the-comments-key"),
    pytest.param({"node": {"iphone_struct": {"comment_count": 3}}}, None, id="only-inside-the-raw-record"),
    pytest.param({"node": {"comment_count": None}}, None, id="count-none"),
    pytest.param({"node": {"comment_count": True}}, None, id="count-bool-true"),
    pytest.param({"node": {"comment_count": False}}, None, id="count-bool-false"),
    pytest.param({"node": {"comment_count": -1}}, None, id="count-negative"),
    pytest.param({"node": {"comment_count": 2.0}}, None, id="count-whole-float"),
    pytest.param({"node": {"comment_count": "2"}}, None, id="count-digit-string"),
    pytest.param({"node": {"comment_count": [2]}}, None, id="count-list"),
    pytest.param({"node": {"comment_count": {"count": 2}}}, None, id="count-dict"),
    pytest.param({"node": {}}, None, id="node-empty"),
    pytest.param({"instaloader": {"node_type": "Post", "version": "4.16.1"}}, None, id="node-missing"),
    pytest.param({"node": None}, None, id="node-none"),
    pytest.param({"node": [{"comment_count": 2}]}, None, id="node-list"),
    pytest.param({"node": "comment_count"}, None, id="node-string"),
    pytest.param({"node": 2}, None, id="node-number"),
    pytest.param({"comment_count": 2}, None, id="count-beside-node-not-inside"),
    pytest.param({}, None, id="argument-empty-dict"),
    pytest.param(None, None, id="argument-none"),
    pytest.param([{"node": {"comment_count": 2}}], None, id="argument-list"),
    pytest.param('{"node": {"comment_count": 2}}', None, id="argument-string"),
    pytest.param(2, None, id="argument-number"),
])
def test_the_reported_count_is_the_raw_count_or_nothing(metadata, expected):
    before = repr(metadata)
    reported = reported_comment_count(metadata)
    if expected is None:
        assert reported is None
    else:
        assert type(reported) is int and reported == expected  # `==` alone would take False for 0
    assert repr(metadata) == before


def test_a_present_zero_is_zero_and_a_missing_count_is_unknown():
    present = reported_comment_count({"node": {"comment_count": 0, "edge_media_to_parent_comment": TOOLS_OWN_ZERO}})
    missing = reported_comment_count({"node": {"edge_media_to_parent_comment": TOOLS_OWN_ZERO}})
    assert type(present) is int and present == 0
    assert missing is None


class CountSubclass(int):
    pass


@pytest.mark.parametrize("value", [2, 0], ids=["two", "zero"])
def test_the_reported_count_is_a_plain_int_even_when_the_input_holds_an_int_subclass(value):
    reported = reported_comment_count({"node": {"comment_count": CountSubclass(value)}})
    assert type(reported) is int and reported == value


# ---------- I. purity ----------

def test_the_module_imports_nothing_but_json_and_typing_names():
    tree = ast.parse(Path(MODULE.__file__).read_text(encoding="utf-8"))
    imported = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            imported.update(alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom):
            imported.add("." * node.level + (node.module or ""))
    assert imported <= {"__future__", "json", "typing", "collections.abc"}


def test_the_module_prints_nothing_opens_nothing_and_keeps_no_global_that_can_change():
    tree = ast.parse(Path(MODULE.__file__).read_text(encoding="utf-8"))
    names = {node.id for node in ast.walk(tree) if isinstance(node, ast.Name)}
    assert names.isdisjoint({"print", "open", "input", "exec", "eval", "__import__"})
    assert not any(isinstance(node, (ast.Global, ast.Nonlocal)) for node in ast.walk(tree))

    def constant(node):
        return isinstance(node, ast.Constant) or (isinstance(node, ast.Tuple) and all(map(constant, node.elts)))

    for statement in tree.body:
        if isinstance(statement, (ast.Assign, ast.AnnAssign)):
            assert constant(statement.value), "a module-level name holds something that can change"
        else:
            assert isinstance(statement, (ast.Expr, ast.Import, ast.ImportFrom, ast.FunctionDef))
            assert not isinstance(statement, ast.Expr) or constant(statement.value)  # the docstring only


def test_nothing_is_remembered_between_two_calls():
    raw = read("thread.raw.json")
    rows, counts = convert(raw)
    rows.clear()
    counts["parents"] = 99
    again, counted_again = convert(raw)  # no id is a duplicate now, and no earlier result comes back
    assert_rows(again, THREAD_ROWS)
    assert counted_again == tally(parents=1, replies=1)
    assert comments_json(again) == comments_json(convert(raw)[0])
    metadata = {"node": {"comment_count": 2}}
    assert reported_comment_count(metadata) == reported_comment_count(metadata) == 2


def test_the_module_offers_exactly_the_three_functions():
    own = {name for name, value in vars(MODULE).items()
           if not name.startswith("_") and getattr(value, "__module__", None) == MODULE.__name__}
    assert own == {"normalize_comments", "comments_json", "reported_comment_count"}
    parameters = inspect.signature(normalize_comments).parameters
    assert list(parameters) == ["raw", "uploader_id"]
    assert parameters["raw"].kind is inspect.Parameter.POSITIONAL_OR_KEYWORD
    assert parameters["raw"].default is inspect.Parameter.empty
    assert parameters["uploader_id"].kind is inspect.Parameter.KEYWORD_ONLY
    assert parameters["uploader_id"].default is None
    assert list(inspect.signature(comments_json).parameters) == ["rows"]
    assert list(inspect.signature(reported_comment_count).parameters) == ["post_metadata"]
    with pytest.raises(TypeError):
        normalize_comments([], 5)


def test_the_docstrings_say_what_they_must():
    assert (MODULE.__doc__ or "").strip()
    # The count's meaning is left open on purpose: the docstring has to say that replies may or may not be in it.
    assert "replies" in (reported_comment_count.__doc__ or "")


# ---------- no value in the input breaks the conversion (the checks of `convert` are the assertions) ----------

ODD_VALUES = [None, True, False, 0, 1, -1, 2.0, 1.5, LATEST_TIMESTAMP + 1, 1765432100000, "", "   ", " 5 ", "root", "5",
              "t", PLAIN, "javascript:invented()", [], [None], [5], ["t"], {}, {"id": 5}, {"id": 5, "text": "t"},
              [{"id": 5, "text": "t"}], [{"id": 1, "text": "t"}]]
OWNER = {"id": 7, "pk": 8, "username": "invented_name", "profile_pic_url_hd": LARGE, "profile_pic_url": PLAIN}


def whole(ident, **changed):
    """A comment or reply with every key the tool writes, some of them changed."""
    return {"id": ident, "created_at": 1765432100, "text": "t", "owner": OWNER, "likes_count": 1, **changed}


@pytest.mark.parametrize("key", ["id", "created_at", "text", "owner", "likes_count", "answers"])
def test_no_value_of_a_comment_key_breaks_the_conversion(key):
    for value in ODD_VALUES:
        convert([{**whole(1, answers=[whole(2)]), key: value}], uploader_id=7)
        convert([whole(1, answers=[{**whole(2), key: value}, whole(3)])], uploader_id=7)


@pytest.mark.parametrize("key", ["id", "pk", "username", "profile_pic_url_hd", "profile_pic_url", "iphone_struct"])
def test_no_value_of_a_commenter_key_breaks_the_conversion(key):
    for value in ODD_VALUES:
        owner = {**OWNER, key: value}
        convert([whole(1, owner=owner, answers=[whole(2, owner=owner)])], uploader_id=7)


def test_no_value_as_the_uploader_id_or_as_a_whole_comment_breaks_the_conversion():
    for value in ODD_VALUES:
        convert([whole(1, answers=[whole(2)])], uploader_id=value)
        convert([value, whole(1, answers=[value, whole(2)])])
