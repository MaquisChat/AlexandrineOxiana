"""Instaloader's comments file for a picture post, turned into the app's saved-comment rows.

Instaloader writes a post's comments as a nested JSON array in its own shape: a top-level comment holds
its replies in `answers`, one level deep, and a reply does not name its parent
(instaloader/instaloader.py:381-392 at v4.16.1; the format study of 16 December 2026, sections 4.4 and 10).
The app saves comments as a flat array of rows, the whole content of a `.comments.json` file, which its
reader turns into what a person sees (packages/library/src/capture/comment-original.ts, parseSavedComments).

Ids become strings here. The tool writes the id of every reply, and on its path for posts with many
comments also the id of a top-level comment, as a JSON number (instaloader/structures.py:65, 786, 837 at
v4.16.1). JavaScript cannot hold every whole number above 9007199254740991: two different ids can become
one number as soon as JavaScript parses the file, and the reader then cannot link a reply to its parent
(the format study, checks 13.2 and 13.3). Python's whole numbers are exact, so the change is made on this
side, before any JavaScript reads the file.

Pure: this module reads no file, starts no program, uses no network, logs nothing and never changes its
arguments. Its inputs are expected to come from `json.loads`, which builds plain dicts, lists, strings and numbers.
"""
from __future__ import annotations

import json

# 1 January 2100 UTC, in seconds. A created_at in milliseconds lies far beyond it and is left out instead of
# being shown as a date tens of thousands of years away.
_LATEST_TIMESTAMP = 4102444800
# Where the commenter's picture address is looked for, in this order: the key the tool writes on its path
# for posts with many comments (instaloader/structures.py:1101 at v4.16.1), then the key assumed for its older
# path, whose keys the source does not settle (the format study, sections 4.4 and 10.2).
_PICTURE_KEYS = ("profile_pic_url_hd", "profile_pic_url")
_WEB_ADDRESS = ("https://", "http://")


def _identifier(value: object) -> str | None:
    """A usable comment or commenter id, as the string that is written. None when it is not usable.

    A whole number is written digit for digit, so the number 5 and the string "5" are one identifier. A
    string is taken as it is: on the tool's older path a top-level id is passed on as Instagram sent it
    (instaloader/structures.py:80 at v4.16.1). The reader takes a `parent` of "root" for "no parent"
    (comment-original.ts:44), so a row with that id could never be linked to.
    """
    if isinstance(value, bool):  # True is an int in Python
        return None
    if isinstance(value, int):
        return str(value)
    # U+FEFF counts as white space here: the reader's identifier() (comment-original.ts:24) uses JavaScript's
    # trim(), which removes it, while Python's strip() does not. A non-empty string without padding at either
    # end is never blank, so this one test serves for both.
    if (isinstance(value, str) and value and value == value.strip() and value[0] != "\ufeff"
            and value[-1] != "\ufeff" and value != "root"):
        return value
    return None


def _whole_number(value: object) -> int | None:
    """The value when it is a whole number. A bool is not one, although True is an int in Python."""
    if isinstance(value, bool) or not isinstance(value, int):
        return None
    return value


def _commenter(owner: object, uploader: str | None) -> dict[str, object]:
    """The commenter's keys of a row, in row order, from the tool's `owner`.

    Nothing else is taken. On the path for posts with many comments `owner` also holds the full name, the
    private-account flag and Instagram's whole record of the person (instaloader/structures.py:1096-1103 at
    v4.16.1). On the older path it has `username` and one of `id` or `pk` (instaloader/structures.py:996-998).
    """
    keys: dict[str, object] = {}
    if not isinstance(owner, dict):
        return keys
    username = owner.get("username")
    if isinstance(username, str) and username.strip():
        keys["author"] = username
    author_id = _identifier(owner.get("id"))
    if author_id is None:
        author_id = _identifier(owner.get("pk"))
    if author_id is not None:
        keys["author_id"] = author_id
        if author_id == uploader:
            keys["author_is_uploader"] = True
    for key in _PICTURE_KEYS:
        address = owner.get(key)
        if isinstance(address, str) and address.startswith(_WEB_ADDRESS):
            keys["author_thumbnail"] = address
            break
    return keys


def _own_answers(answers: object) -> int:
    """How many things the `answers` of a reply holds. None of them is written: the tool's replies have no
    replies of their own (instaloader/structures.py:31-36 at v4.16.1)."""
    if answers is None:
        return 0
    if isinstance(answers, list):
        return len(answers)
    return 1


def normalize_comments(raw: object, *, uploader_id: object = None) -> tuple[list[dict[str, object]], dict[str, int]]:
    """The saved-comment rows for the parsed content of the tool's comments file, and what was counted.

    Every top-level comment is followed at once by its replies, in the order of the file. A row has only
    these keys, in this order, each only when the file gives a usable value: `id`, `parent`, `text`,
    `author`, `author_id`, `author_is_uploader`, `author_thumbnail`, `like_count`, `timestamp`. `parent` is
    "root" for a top-level comment. For a reply it is the id of its parent's row, and it is absent when no
    row with that id is in the output. `uploader_id` is the id of the post's owner, when known: the rows of
    that commenter are marked.

    The counts: `parents` and `replies` are the rows written; `unlinked_replies` the replies written without
    a parent; `without_id` the rows written without an id; `duplicates` the entries left out because a row
    with their id was already written; `dropped` everything else that was left out.

    Raises ValueError with a fixed message when `raw` is not a list. The message holds no data.
    """
    if not isinstance(raw, list):
        raise ValueError("comments are not a list")
    uploader = _identifier(uploader_id)
    rows: list[dict[str, object]] = []
    counts = {"parents": 0, "replies": 0, "unlinked_replies": 0, "without_id": 0, "dropped": 0, "duplicates": 0}
    written: set[str] = set()  # the ids of the rows in `rows`

    def add(entry: object, parent: str | None, *, reply: bool) -> None:
        # The reader skips a row whose text is not a string (comment-original.ts:39). Read once, so the value
        # checked is the value written.
        text = entry.get("text") if isinstance(entry, dict) else None
        if not isinstance(text, str):
            counts["dropped"] += 1
            return
        identifier = _identifier(entry.get("id"))
        if identifier is not None and identifier in written:
            counts["duplicates"] += 1
            return
        row: dict[str, object] = {}
        if identifier is None:
            counts["without_id"] += 1
        else:
            row["id"] = identifier
        if not reply:
            row["parent"] = "root"
            counts["parents"] += 1
        else:
            counts["replies"] += 1
            # Looked up before this row's own id is noted, so that a reply is never its own parent.
            if parent is not None and parent in written:
                row["parent"] = parent
            else:
                counts["unlinked_replies"] += 1
        row["text"] = text
        row.update(_commenter(entry.get("owner"), uploader))
        likes = _whole_number(entry.get("likes_count"))
        if likes is not None and likes >= 0:
            row["like_count"] = likes
        created = _whole_number(entry.get("created_at"))
        if created is not None and 0 < created <= _LATEST_TIMESTAMP:
            row["timestamp"] = created
        rows.append(row)
        if identifier is not None:
            written.add(identifier)

    for entry in raw:
        add(entry, None, reply=False)
        if not isinstance(entry, dict):
            continue
        answers = entry.get("answers")
        if answers is None:
            continue
        if not isinstance(answers, list):
            counts["dropped"] += 1
            continue
        # The nesting is the only link: a reply does not name its parent (instaloader/instaloader.py:381-392).
        parent = _identifier(entry.get("id"))
        for answer in answers:
            add(answer, parent, reply=True)
            if isinstance(answer, dict):
                counts["dropped"] += _own_answers(answer.get("answers"))
    return rows, counts


def comments_json(rows: list[dict[str, object]]) -> str:
    """The whole content of a `.comments.json` file for these rows: one line, ASCII only, no final line break.

    The ASCII escapes are deliberate: half of an emoji pair in a text can be parsed by Python but cannot be
    written as UTF-8 (the format study of 16 December 2026, check 13.7).
    """
    return json.dumps(rows, ensure_ascii=True)


def reported_comment_count(post_metadata: object) -> int | None:
    """The comment count Instagram itself sent for the post, or None when it sent none.

    `post_metadata` is the parsed content of the tool's metadata file for the post. Only the raw
    `node.comment_count` is read. The tool's own `node.edge_media_to_parent_comment.count` turns "no count"
    into 0 (instaloader/structures.py:316-319 at v4.16.1), and a zero is only evidence when Instagram itself
    sent it. Nothing is said here about whether the count includes replies.
    """
    if not isinstance(post_metadata, dict):
        return None
    node = post_metadata.get("node")
    if not isinstance(node, dict):
        return None
    count = _whole_number(node.get("comment_count"))
    return int(count) if count is not None and count >= 0 else None
