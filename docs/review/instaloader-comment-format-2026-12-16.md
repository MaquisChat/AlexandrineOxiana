# The data Instaloader produces for a post's comments (format study for T2)

16 December 2026 UTC. Read-only research for the T2 normalizer (records `docs/handoff/HANDOVER-2026-12-15.md:41, 52-56`; records `docs/PLAN.md:35`). Instaloader was not downloaded, installed or run, and nothing was signed in to. Instagram was not contacted. The only file written is this report. The small local checks that were run are listed in section 13.

How to read the citations:

- **IL** `file:line` is Instaloader's own source at tag `v4.16.1`, commit `1edcfb49130506d222d53ea283ae94334f99252c`. Browse it at `https://github.com/instaloader/instaloader/blob/v4.16.1/<file>`.
- **base** `file:line` is the project's code at the verified base commit `e8beedbf` (`held/p2-picture-comment-governance`).
- **records** `file:line` is the project's records on branch `work` (head `7b4594aa` when read).
- **Reading** marks a conclusion drawn from the source text. The tool was never run, so none of its behaviour was observed.

---

## 1. The short answer

1. **File.** `--comments` writes one file per post, `<folder>/<file name>_comments.json` (IL `instaloader/instaloader.py:426`). It is always plain JSON: an array, indented by four spaces, ASCII only, with no final line break (IL `instaloader/instaloader.py:421-423`). It is never compressed. Only the post's metadata file is compressed (IL `instaloader/instaloader.py:368-373`).
2. **Shape.** Each top-level comment is an object with the keys `id`, `created_at`, `text`, `owner`, `likes_count`, `answers`, in that order. Each reply sits inside its parent's `answers` list and has the first five keys only (IL `instaloader/instaloader.py:381-392`). Replies are one level deep. A reply carries no pointer to its parent. The file names neither the post nor a total.
3. **IDs are JSON numbers, not strings.** This holds for every reply, and for every top-level comment of a post that reports more than 12 comments (IL `instaloader/structures.py:65, 786, 837, 882-885`). For a post that reports 1 to 12 comments the top-level `id` is whatever Instagram sent, unconverted (IL `instaloader/structures.py:80, 887-894`); its type could not be confirmed. JavaScript reads the two invented IDs 18000000000000000001 and 18000000000000000002 as one and the same number (check 13.2). The change to strings must therefore happen in Python, before any JavaScript reads the file (base `packages/library/src/capture/link-capture.ts:326`; base `packages/library/src/capture/comment-original.ts:23-26`).
4. **The commenter.** For a post with more than 12 comments, `owner` has exactly six keys: `id`, `username`, `is_private`, `full_name`, `profile_pic_url_hd`, `iphone_struct`. The last one is Instagram's whole record of that person, unfiltered (IL `instaloader/structures.py:1096-1103, 1116-1125`). "As the tool gives it" is therefore more than a profile-picture address.
5. **Totals.** The post's reported count is in the post's metadata file: `node.comment_count` when Instagram sent it, and `node.edge_media_to_parent_comment.count`, which the tool sets itself and where a missing count becomes 0 (IL `instaloader/structures.py:291, 316-319`). The source's only statement about replies is the one-line description "Comment count including answers" (IL `instaloader/structures.py:754`). The tool never compares what it fetched with that count.
6. **Zero is special.** With a count of 0, or with no count at all, the tool asks for no comments and writes no file (IL `instaloader/structures.py:317, 867-869`; IL `instaloader/instaloader.py:450-452`). A "verified zero" can rest only on the raw `comment_count` being present and 0.
7. **Later runs merge.** If the file already exists, the tool fetches everything again and joins old and new by `id`. It keeps the old text and the old `owner`, takes the new like count, and keeps comments that have since been deleted (IL `instaloader/instaloader.py:394-410, 427-431, 444-451`; check 13.5). Counts mean something only if each run writes into a fresh, empty folder with `--no-resume`.
8. **Sign-in from the browser** exists since version 4.11 as `--load-cookies BROWSER`. It needs the optional library browser_cookie3 (IL `docs/cli-options.rst:209-221`; IL `setup.py:25-27`). The command line then always writes the session cookies to a file at the end of the run and prints the account name (IL `instaloader/__main__.py:128-129, 334-336`).
9. **Version.** 4.16.1, released 29 November 2026, MIT, Python 3.10 or newer, one required dependency (`requests>=2.25`), a pure-Python wheel (IL `setup.py:24, 42, 49`; package index, section 8).
10. **Rate limits.** The tool paces itself. After an HTTP 429 it sleeps inside its own process, up to about 30 minutes for the endpoint it uses for comments, and then tries again, three attempts in all by default (IL `instaloader/instaloadercontext.py:565-568, 1016-1026, 1062-1082`).

---

## 2. Sources and method

| Source | What | How it was read |
|---|---|---|
| `https://github.com/instaloader/instaloader` at tag `v4.16.1` | Source and documentation sources | `git ls-remote` gave: tag object `0174ffee8047eb759b6c241d0a98220ccdd5332f`, commit `1edcfb49130506d222d53ea283ae94334f99252c`, which was also the head of `master` on 16 December 2026. Files were read from `https://raw.githubusercontent.com/instaloader/instaloader/v4.16.1/<file>` to the screen with line numbers. Nothing was saved. |
| Files read at the tag | `instaloader/__init__.py`, `__main__.py`, `instaloader.py`, `instaloadercontext.py`, `structures.py`, `nodeiterator.py`, `exceptions.py`; `setup.py`, `LICENSE`, `Pipfile`; `docs/cli-options.rst`, `docs/basic-usage.rst`, `docs/troubleshooting.rst`, `docs/as-module.rst`, `docs/codesnippets.rst`, `docs/module/structures.rst`, `docs/installation.rst` | As above. Version string: IL `instaloader/__init__.py:4`. |
| `https://instaloader.github.io/module/structures.html`, `https://instaloader.github.io/cli-options.html` | Published documentation | Answered HTTP 200 on 16 December 2026. They repeat the source texts cited below. |
| `https://pypi.org/pypi/instaloader/json`, `https://pypi.org/pypi/browser-cookie3/json` | Package index entries | Read on 16 December 2026. |
| Tags `v4.10.3`, `v4.11`, `v4.14.2`, `v4.15.5` | Comparison of the comment code | The function that writes the comments file is identical, character for character, in all four and in `v4.16.1` (check 13.8). |
| `https://github.com/instaloader/instaloader/issues/<n>` for 2125, 2635, 2526, 2233, 2066 | Reports by users of the tool | Read once earlier in this task. A later plain re-fetch of an issue page was answered HTTP 403 and was not retried. These five are cited from the first reading only, and only as users' reports. |

The documentation never describes the comments file: neither its name nor its structure appears in `docs/` at the tag (a search for `_comments` found nothing). The tag's `test/` folder holds no sample data. Everything in sections 3 to 5 therefore comes from the source code.

---

## 3. Library API (question 1)

### 3.1 `Post.get_comments()`

- Signature: `get_comments(self) -> Iterable[PostComment]` (IL `instaloader/structures.py:823`).
- Needs a sign-in: it raises `LoginRequiredException("Login required to access comments of a post.")` when the session is not signed in (IL `instaloader/structures.py:833-834`). "Signed in" here only means that a user name is set (IL `instaloader/instaloadercontext.py:161-164`).
- What it returns depends on the count the post reports:

| Reported count | What is returned | Requests | Source |
|---|---|---|---|
| 0 | an empty list | none | IL `instaloader/structures.py:867-869` |
| equal to the comments already inside the post's details | a list built from them | none | IL `instaloader/structures.py:876-880` |
| more than 12 | a generator over a mobile-app endpoint, `i.instagram.com/api/v1/media/<id>/comments/` | one per page, plus replies (3.4) | IL `instaloader/structures.py:882-885, 765-821`; the number 12: IL `instaloader/nodeiterator.py:77, 220-222` |
| 1 to 12 | a `NodeIterator` over an older web query | pages of 12 | IL `instaloader/structures.py:887-894`; IL `instaloader/nodeiterator.py:132-135` |

- Reading: for a post loaded by its shortcode, version 4.16.1 always sets the list of comments inside the post's details to empty (IL `instaloader/structures.py:316-319`), so the second row applies only to a post object that already came with comments.
- The function's own description is out of date. It speaks of a "PostComment NamedTuple" with a field "created_at (datetime)" (IL `instaloader/structures.py:826-828`). The class is an ordinary class (IL `instaloader/structures.py:46`) and the field is `created_at_utc` (IL `instaloader/structures.py:82-85`).
- The comment in the source explains the two paths: paging through the web query "does not work reliably anymore (issue #2125)" (IL `instaloader/structures.py:883-884`). The mobile path was added in 4.10.3 (IL `instaloader/structures.py:769-770`).

### 3.2 `PostComment` (a top-level comment)

| Field | Declared type | Where the value comes from | Source |
|---|---|---|---|
| `id` | `int` | Mobile path: `int(media["pk"])`. Web-query path: the raw value from Instagram, not converted. | IL `instaloader/structures.py:65, 77-80` |
| `created_at_utc` | `datetime` without a time zone, in UTC | `datetime.utcfromtimestamp(node['created_at'])` | IL `instaloader/structures.py:82-85` |
| `text` | not declared | the raw `text` | IL `instaloader/structures.py:67, 87-90` |
| `owner` | `Profile` | Mobile path: built from the comment's `user` record. Web-query path: built from the comment's `owner` record. | IL `instaloader/structures.py:92-99` |
| `likes_count` | not declared | Mobile path: `comment_like_count`. Web-query path: `edge_liked_by.count`, or 0 when absent. | IL `instaloader/structures.py:68-70, 101-104` |
| `answers` | `Iterator[PostCommentAnswer]` | the replies (3.4) | IL `instaloader/structures.py:106-109` |
| `likes` | `Iterable[Profile]`, added in 4.11 | makes further requests; not used by `--comments` | IL `instaloader/structures.py:111-127` |

There is no public field for the parent, for the number of replies or for the post.

### 3.3 `PostCommentAnswer` (a reply)

A `NamedTuple` with exactly five fields: `id: int`, `created_at_utc: datetime`, `text: str`, `owner: 'Profile'`, `likes_count: int` (IL `instaloader/structures.py:31-36`; descriptions at `39-43`). It has no `answers` of its own and no field naming its parent.

- Mobile path: `id=int(child_comment["pk"])`, `created_at_utc=datetime.utcfromtimestamp(child_comment["created_at"])`, `text=child_comment["text"]`, `owner=Profile.from_iphone_struct(...)`, `likes_count=child_comment["comment_like_count"]` (IL `instaloader/structures.py:785-791`).
- Web-query path: `id=int(node['id'])`, the same date conversion, `text=node['text']`, `owner=Profile(..., node['owner'])`, `likes_count` from `edge_liked_by.count` or 0 (IL `instaloader/structures.py:836-841`).

### 3.4 How replies are exposed

`PostComment.answers` is a lazy iterator: the replies are fetched only when it is walked, and it can be walked once (IL `instaloader/structures.py:106-109, 783-809, 843-862`).

- Mobile path (IL `instaloader/structures.py:793-809`): if `child_comment_count` is 0 there are no replies. If it equals the number of `preview_child_comments`, those previews are the replies and no request is made. Otherwise the tool makes **one** request to `api/v1/media/<id>/comments/<pk>/child_comments/` with `max_id` empty and takes every entry of `child_comments` in that one answer. It does not ask for a second page of a reply thread.
- Web-query path (IL `instaloader/structures.py:843-862`): replies come from `edge_threaded_comments`. If not all are present, a second paged query fetches them, 12 per page.

### 3.5 Are IDs integers?

- A reply's `id` is always a Python `int`: it is converted on both paths (IL `instaloader/structures.py:786, 837`).
- A top-level comment's `id` is an `int` on the mobile path (IL `instaloader/structures.py:65`). On the web-query path it is returned as Instagram sent it (IL `instaloader/structures.py:80, 864-866`), although it is declared `int`.
- This changed in 4.11. In 4.10.3 the class was a `NamedTuple` and its `id` was built with `int(...)` on both paths (tag `v4.10.3`, `instaloader/structures.py:46-47, 597, 622, 649-651`). Since 4.11 it is a class that returns the raw value (tag `v4.11`, `instaloader/structures.py:46, 80`).
- The command line copes with mixed types by calling `int()` whenever it sorts or filters (IL `instaloader/instaloader.py:391, 397, 420, 422`), but it compares raw values when it looks for duplicates (IL `instaloader/instaloader.py:401`).
- `Profile.userid` converts to `int` and `Profile.username` lower-cases (IL `instaloader/structures.py:1233-1241`). That applies to the API only. The comments file holds the raw values (4.4).

---

## 4. Command line: what `--comments` writes (question 2)

### 4.1 The option

`--comments` or `-C`: "Download and update comments for each post. This requires an additional request to the Instagram server for each post, which is why it is disabled by default. Requires login." (IL `docs/cli-options.rst:66-70`; IL `instaloader/__main__.py:404-407`). For each post the tool calls its `update_comments` function, and only afterwards writes the post's metadata file (IL `instaloader/instaloader.py:794-800`).

### 4.2 File name

- The name is the post's file name with `_comments.json` added (IL `instaloader/instaloader.py:426`). The post's file name is `<dirname pattern>/<filename pattern>` (IL `instaloader/instaloader.py:727-729`).
- Defaults: folder `{target}`, file name `{date_utc}_UTC` (IL `instaloader/instaloader.py:247-248`; IL `docs/basic-usage.rst:161-168`). The date is the post's creation time in UTC, written as `%Y-%m-%d_%H-%M-%S` (IL `instaloader/instaloader.py:137-138`; IL `docs/basic-usage.rst:201-207`).
- A single post is asked for as `-- -SHORTCODE` (IL `docs/basic-usage.rst:126-131`; IL `instaloader/__main__.py:245-246`). With the defaults, a post created on 1 January 2026 at 11:00:00 UTC gives `-SHORTCODE/2026-01-01_11-00-00_UTC_comments.json`. The folder name starts with a dash.
- The default name does not contain the post's shortcode. The token `{shortcode}` exists for `--filename-pattern` (IL `docs/basic-usage.rst:192-193`).
- The metadata file beside it is `<same name>.json.xz`, or `<same name>.json` with `--no-compress-json` (IL `instaloader/instaloader.py:368-373`). It holds the shortcode as `node.shortcode` (IL `instaloader/structures.py:292, 2444-2447`).

### 4.3 Plain or compressed

Always plain. The file is opened as text and filled with `json.dumps(..., indent=4)` (IL `instaloader/instaloader.py:421-423`). `--no-compress-json` changes the metadata file only (IL `instaloader/instaloader.py:368-373`; IL `instaloader/structures.py:2461-2467`). From the defaults of `json.dumps`:

- The text is ASCII only. A non-ASCII letter is written as `\u00f6`, an emoji as a pair such as `\ud83c\udf3f` (check 13.1).
- There is no line break at the end.
- Keys keep the order in which the tool built them. (The plain metadata file, by contrast, is written with sorted keys: IL `instaloader/structures.py:2467`.)
- The top level is an array (IL `instaloader/instaloader.py:422`).

### 4.4 Structure, key by key

A top-level comment (IL `instaloader/instaloader.py:381-392`):

| Key, in file order | JSON type | Detail | Source |
|---|---|---|---|
| `id` | number (whole) on the mobile path; on the web-query path the type Instagram sent | See 3.5. | IL `instaloader/instaloader.py:382`; IL `instaloader/structures.py:65, 80` |
| `created_at` | number, whole seconds since 1970 in UTC | `int(comment.created_at_utc.replace(tzinfo=timezone.utc).timestamp())` | IL `instaloader/instaloader.py:383` |
| `text` | string (not converted by the tool) | | IL `instaloader/instaloader.py:384` |
| `owner` | object | The commenter; sub-keys below. | IL `instaloader/instaloader.py:385` |
| `likes_count` | number (not converted by the tool) | Can become `null` when an older entry without it is merged. | IL `instaloader/instaloader.py:386, 404` |
| `answers` | array of reply objects; `[]` when there are none | | IL `instaloader/instaloader.py:388-392` |

A reply has `id`, `created_at`, `text`, `owner`, `likes_count` and nothing else (IL `instaloader/instaloader.py:381-386`). Its `id` is always a whole number (IL `instaloader/structures.py:786, 837`).

`owner` on the **mobile path** (posts reporting more than 12 comments) has exactly these keys, in this order (IL `instaloader/structures.py:1096-1103, 1116-1125`):

| Key | Value | Source |
|---|---|---|
| `id` | Instagram's `pk` for the person, unconverted | IL `instaloader/structures.py:1097` |
| `username` | Instagram's `username`, unconverted (not lower-cased in the file) | IL `instaloader/structures.py:1098` |
| `is_private` | Instagram's `is_private` | IL `instaloader/structures.py:1099` |
| `full_name` | Instagram's `full_name` | IL `instaloader/structures.py:1100` |
| `profile_pic_url_hd` | Instagram's `profile_pic_url`. The key says "hd"; the value is the ordinary address. | IL `instaloader/structures.py:1101` |
| `iphone_struct` | The whole record of that person as Instagram sent it. The tool copies it without reading its other keys. | IL `instaloader/structures.py:1102, 1123-1124` |

The five raw keys `pk`, `username`, `is_private`, `full_name`, `profile_pic_url` must exist: the tool reads each one directly (IL `instaloader/structures.py:1097-1101`).

`owner` on the **web-query path** (posts reporting 1 to 12 comments) is a copy of the `owner` record Instagram sent with the comment, minus four keys the tool always removes (IL `instaloader/structures.py:99, 1116-1122`). The source confirms only that it has `username` and one of `id` or `pk` (IL `instaloader/structures.py:996-998`). Its other keys could not be determined.

What the file does **not** contain (IL `instaloader/instaloader.py:381-392, 422`): a pointer from a reply to its parent (the nesting is the only link), a reply count, the post's id or shortcode, a total, the tool's version, the time of the fetch, any mark that the list is complete or partial, any mark that a commenter is the post's author.

Order (IL `instaloader/instaloader.py:390-392, 397-398, 409, 420-423`): top-level comments newest first, by `created_at`; equal times by `id` ascending. Replies by `id` descending after a fresh fetch, and newest first after a merge. A top-level entry whose `id` also appears among any replies is left out.

### 4.5 How an existing file is updated on a later run

Reading of IL `instaloader/instaloader.py:394-452`, confirmed with a re-implementation on invented data (check 13.5):

1. The existing file is read. A missing or unparsable file counts as an empty list, without a message (`427-431`).
2. All comments are fetched again from the start and added after the old ones (`433, 444-445`). There is no "only new comments" request.
3. Entries with the same `id` are joined. The **older** entry is kept, with its old `text` and old `owner`; only its `likes_count` is replaced by the newer value, and the replies of both are joined in the same way (`394-410`).
4. Consequences: an edited comment keeps its old text. A comment deleted on Instagram stays in the file. A changed user name or picture address is not refreshed. A number-typed `id` and a string-typed `id` with the same digits are not joined (`401`).
5. The whole file is written again in place (`421-423`). It is not written to a temporary file first.
6. If the post now reports 0 comments, nothing is fetched and the old entries are written back (`450-452`; IL `instaloader/structures.py:867-869`).

### 4.6 When no file, or a partial file, is written

| What happens | Comments file | Metadata file | Process result (reading) | Source |
|---|---|---|---|---|
| Finished, at least one comment | written or merged; the word `comments` is printed | written afterwards; `json` is printed | 0 | IL `instaloader/instaloader.py:378, 450-452, 794-800` |
| Count is 0 or absent | none | written | 0 | IL `instaloader/structures.py:317, 867-869`; IL `instaloader/instaloader.py:450` |
| Not signed in | none | not written | 1 | IL `instaloader/structures.py:833-834`; IL `instaloader/__main__.py:234, 601-602` |
| A request fails after the last attempt, or another error of the tool's own kind | not written; an older file stays as it was; the rows fetched in this run are lost | not written | 1 | IL `instaloader/instaloader.py:446-451`; IL `instaloader/instaloadercontext.py:198-212, 591-594` |
| Abort (a status listed in `--abort-on`, Instagram demanding a check, or the session logged out) | what was fetched so far is saved, with nothing marking it as partial | not written | 4, or 1 if any error was recorded earlier | IL `instaloader/instaloader.py:446-449`; IL `instaloader/__main__.py:331-333, 601-602` |
| Interrupt signal | what was fetched so far is saved | not written | 5, or 1 as above | IL `instaloader/instaloader.py:446-449`; IL `instaloader/__main__.py:328-330` |
| A key the tool expects is missing in Instagram's answer | not written | not written | not handled by the tool: Python's own error report | IL `instaloader/structures.py:65-69, 786-790`; IL `instaloader/__main__.py:603-611` |

- The printed words go through the tool's `log`, which `--quiet` silences (IL `instaloader/instaloadercontext.py:166-169`). Error lines go to the error stream (IL `instaloader/instaloadercontext.py:171-178`). They can contain request addresses and up to 500 characters of an answer from Instagram (IL `instaloader/instaloadercontext.py:433-434, 453-458`), so they are private text.
- Resume files. The comment loop is wrapped in the tool's resume helper (IL `instaloader/instaloader.py:435-443`). It acts only on the web-query path (IL `instaloader/nodeiterator.py:313-315`). After any error it writes `<file name>_iterator_<code>.json.xz`, and a later run in the same folder continues from that position (IL `instaloader/instaloader.py:440`; IL `instaloader/nodeiterator.py:317-340`). The rows before that position were not saved by the failed run (previous table), so they would be missing. The documentation's list of resumable things does not mention comments (IL `docs/cli-options.rst:288-293`). `--no-resume` switches the helper off (IL `docs/cli-options.rst:305-308`; IL `instaloader/__main__.py:496-498, 550`).

### 4.7 Switches the source shows (not a tested command)

`--comments` (IL `instaloader/__main__.py:404-407`), `--no-compress-json` (`418-419`), `--no-metadata-json` (`414-415`), `--no-resume` (`496-498`), `--dirname-pattern` (`476-479`), `--filename-pattern` (`480-484`), `--no-pictures` (`392-394`), `--no-videos` (`395-396`), `--no-captions` (`408-409`), `--quiet` (`517-520`), `--abort-on` (`510-512`), `--max-connection-attempts` (`503-506`), `--sessionfile` (`467-469`), `--load-cookies` (`463-464`). Several `-- -SHORTCODE` targets can be given to one process; each is handled inside its own error catcher (IL `instaloader/__main__.py:209, 234, 245-246`). The module can be started as `python -m instaloader` (IL `instaloader/__main__.py:615-616`). Reading: with `--no-pictures --no-videos --no-captions` the post function skips every picture, video and caption step and goes on to comments and metadata (IL `instaloader/instaloader.py:733-788`).

### 4.8 A trap in the worker's file listing

The worker recognises a comments file by the ending `.comments.json` (base `services/media-worker/ao_worker/download.py:522, 534-536`). Instaloader's file ends in `_comments.json`, which does not match. For any tool other than yt-dlp the worker counts every other `.json` file as post metadata (base `services/media-worker/ao_worker/download.py:537-538`). The raw Instaloader files must therefore be consumed by the normalizer and kept out of that listing.

---

## 5. Totals and completeness (question 3)

### 5.1 Fields of the saved post metadata that state a comment count

The metadata file is `{"node": ..., "instaloader": {"version": ..., "node_type": ...}}` (IL `instaloader/structures.py:2444-2447`).

| Field | Who sets it | Notes | Source |
|---|---|---|---|
| `node.comment_count` | Instagram. The tool copies Instagram's whole record of the post into `node`. | Present only if Instagram sent it. The tool itself reads it with a fallback. | IL `instaloader/structures.py:291, 317` |
| `node.edge_media_to_parent_comment.count` | The tool: `media.get("comment_count") or 0` | Always present. **A missing or empty count becomes 0.** This is the number the tool acts on. | IL `instaloader/structures.py:316-319, 760-761` |
| `node.edge_media_to_comment.count` | Instagram, in older answers | Read first when present. | IL `instaloader/structures.py:757-759, 762-763` |
| `node.comments` and `node.iphone_struct.comment_count` | For a post object built from a mobile-app record: the first is set by the tool, the second is Instagram's raw value. | Appear only for such objects. Which listings build them was not traced (they are created at `1468, 2224, 2260`). The `Post.comments` property does not read `node.comments` (`752-763`). | IL `instaloader/structures.py:215-249` |

The count is read with the post's details, before the comments are fetched (IL `instaloader/instaloader.py:794-796`; IL `instaloader/structures.py:436-449`). `--no-metadata-json` removes the only saved source of the count (IL `instaloader/__main__.py:414-415`).

### 5.2 Does the count include replies?

- The source says so in one line: the `Post.comments` property is described as "Comment count including answers" (IL `instaloader/structures.py:754`). The published documentation repeats the line.
- The tool acts on it: it treats the post's details as complete when the count equals top-level comments plus replies (IL `instaloader/structures.py:876-880`).
- The source gives no evidence for the claim. The key the tool fills is called `edge_media_to_parent_comment` (IL `instaloader/structures.py:316`), which by its name suggests the opposite.
- Nothing in the source or documentation says how hidden, filtered or deleted comments are counted.
- The tool's general iterator warns that Instagram's `count` "is not always the total count this iterator will yield" (IL `instaloader/nodeiterator.py:178-181`).
- Users' reports, not maintainers' statements: fewer comments saved than the count shown, for example about 9,000 of 17,000 (issue 2066) and missing top comments (issue 2233). Both were closed without a fix being stated.

So the handover's rule "Never assume that a reported total includes replies" (records `docs/handoff/HANDOVER-2026-12-15.md:60`) stands. The most the source supports is: "the tool's authors describe the count as including replies".

### 5.3 What the tool does not check

- It never compares the number of comments fetched with the count (IL `instaloader/instaloader.py:444-452`).
- On the mobile path a list ends when Instagram's answer has no `next_min_id` (IL `instaloader/structures.py:817-819`). An answer without a `comments` key counts as an empty page (IL `instaloader/structures.py:812`).
- A reply thread is asked for once and not paged (IL `instaloader/structures.py:802-809`).
- Instagram's own per-comment reply count (`child_comment_count`) is used during the fetch (IL `instaloader/structures.py:793-797`) but is not written to the file (IL `instaloader/instaloader.py:381-392`). A reader of the file cannot check whether a thread is complete.

### 5.4 The evidence a consumer has

| Evidence | What it shows | What it does not show | Source |
|---|---|---|---|
| Process result 0 | No error was recorded. | That every comment was returned. | IL `docs/basic-usage.rst:328-329`; 5.3 |
| Process result 1 | Some error was recorded, or the run crashed. Also replaces 4 and 5 when an earlier error was recorded. | Which post was affected. | IL `instaloader/__main__.py:600-602`; IL `docs/basic-usage.rst:331-334` |
| Process results 2, 3, 4, 5 | Wrong options; sign-in failed; aborted; interrupted. | | IL `docs/basic-usage.rst:336-353`; IL `instaloader/__main__.py:25-32` |
| Process result 99 | An error of the tool's own kind reached the top of the program. The documentation does not list this value. | | IL `instaloader/__main__.py:32, 609-611` |
| The metadata file exists in a fresh folder | The comment step returned without an error in that run. | Completeness. | IL `instaloader/instaloader.py:794-800` |
| The words `comments` and `json` on the output | The same, when `--quiet` is not used. | | IL `instaloader/instaloader.py:378, 452` |
| No `_iterator_` resume file | The web-query loop was not interrupted. | | IL `instaloader/nodeiterator.py:335-343` |
| Rows saved (top-level plus replies) against `node.comment_count` | Agreement or disagreement of two numbers taken at slightly different moments. | Which of the two is right. | 5.1, 5.2 |

### 5.5 What could justify calling a total "verified"

This is a proposal built only from the facts above. The decision belongs to the coordinator and the owner (section 11, question 8).

A total could be called verified only when all of these hold: the run wrote into a fresh, empty folder with the resume helper off (4.5, 4.6); the process result was 0; the metadata file exists and its raw `node.comment_count` is a whole number; and the rows saved, top-level comments plus replies, equal that number. Even then it means "equal to the count Instagram reported", not "proved complete" (5.2, 5.3).

| Case for the T2 tests | Metadata | Comments file | Rows | What the sources allow one to say |
|---|---|---|---|---|
| Verified total of two | `comment_count` 2 | example A (one parent, one reply) | 2 | Saved equals reported, in the meaning the tool's authors give the count. |
| Parent-only total | `comment_count` 1 | example A | 2 | The reported number equals the top-level comments alone. The count cannot be trusted to include replies. Uncertain. |
| Unknown total | no metadata file, or no readable `comment_count` | example A | 2 | No evidence of completeness. |
| Verified zero | `comment_count` 0, present | no file | 0 | Zero as reported. The tool asked for no comments in this case, so nothing else supports it (IL `instaloader/structures.py:867-869`). |
| Zero without a count | `comment_count` absent or `null`; the tool's own field then says 0 | no file | 0 | Not a verified zero: the tool turned "no count" into 0 and asked for nothing (IL `instaloader/structures.py:317, 867-869`). |
| Fewer than reported | `comment_count` 5 | example A | 2 | Incomplete, or the count means something else. Uncertain. |
| More than reported | `comment_count` 2 | three rows | 3 | The count was read before the comments. Uncertain. |

Two points follow for the normalizer. It must read the raw `node.comment_count`, not the tool's derived field, or it cannot tell zero from "no count". And a single 4.16.1 run cannot produce "comments saved but count absent" for a post loaded by shortcode, because an absent count stops the fetch; that case stands for a missing or unreadable metadata file.

---

## 6. Sign-in (question 4)

The owner decided "Picture-post comments only with your browser's sign-in" (records `docs/review/owner-answers-2026-12-08.md:72`).

| Way | Since | Needs | Left on disk | Source |
|---|---|---|---|---|
| `--login NAME`, password typed or given | long-standing | the account's password | a session file, by default `~/.config/instaloader/session-NAME` | IL `docs/cli-options.rst:197-207, 230-242`; IL `docs/basic-usage.rst:63-66`; IL `instaloader/instaloader.py:30-46` |
| `--login NAME` with a session file made earlier (`--sessionfile` chooses the path) | long-standing | that file | the file is written again at the end of the run | IL `instaloader/__main__.py:167-176, 334-336`; IL `docs/basic-usage.rst:360-374` |
| `--load-cookies BROWSER`, optionally `--cookiefile FILE` | **4.11** | the optional library browser_cookie3, and the browser signed in to Instagram | a session file named after the account, written at the end of the run | IL `docs/cli-options.rst:209-228`; IL `instaloader/__main__.py:18-22, 85-129, 161-165, 334-336`; IL `setup.py:25-27` |
| From other code: `load_session(username, cookies)`, `load_session_from_file`, `context.update_cookies(cookies)`, then `test_login()` | 4.10, 4.11 | cookies supplied by the caller | nothing, unless the caller saves a session file | IL `instaloader/instaloader.py:597-650`; IL `instaloader/instaloadercontext.py:250-264`; IL `docs/as-module.rst:26-30` |

What `--load-cookies` does, step by step (IL `instaloader/__main__.py:85-129`):

1. It needs browser_cookie3. Without it the run stops with "browser_cookie3 library is needed to load cookies from browsers" and result 2 (IL `instaloader/__main__.py:162-165, 603-605`).
2. The code accepts brave, chrome, chromium, edge, firefox, librewolf, opera, opera_gx, safari and vivaldi (IL `instaloader/__main__.py:86-97`). The documentation also lists "Arc" (IL `docs/cli-options.rst:217`), which the code does not accept (IL `instaloader/__main__.py:99-102`). The app's five browsers, chrome, firefox, safari, edge and brave (base `services/media-worker/ao_worker/download.py:46`; base `packages/library/src/capture/link-capture.ts:55`), are all accepted.
3. It asks the library for the browser's whole cookie store and keeps every cookie whose site name contains the letters `instagram` (IL `instaloader/__main__.py:104-109, 121`).
4. It checks the sign-in with two requests: Instagram's start page, then one query for the account's own profile (IL `instaloader/__main__.py:123-126`; IL `instaloader/instaloadercontext.py:274-298, 637-657`). If that fails the result is 3 (IL `instaloader/__main__.py:125-126, 606-608`).
5. It prints three plain lines that `--quiet` does not silence: "Cookies loaded successfully from ...", "... has been successfully logged in." and "Next time use --login=... to reuse the same session.", the last two with the account name (IL `instaloader/__main__.py:112, 128-129`).
6. At the end of the run it saves the session to a file (IL `instaloader/__main__.py:334-336`). The documentation states this as intended: "Once logged in via browser cookies, Instaloader saves the session, allowing you to use --login in subsequent runs." (IL `docs/cli-options.rst:219`).

Other facts:

- `--login` and `--load-cookies` cannot be combined (IL `instaloader/__main__.py:555-556`).
- `--cookiefile` is a browser profile's own cookie file, for use with `--load-cookies` only (IL `docs/cli-options.rst:223-226`).
- The session file is a Python pickle of the cookies, a dictionary of names and values. Loading a pickle runs whatever it contains, so only a file the tool itself wrote should ever be loaded. A newly created folder gets mode 0700 and the file mode 0600 (IL `instaloader/instaloadercontext.py:246-248, 266-272`; IL `instaloader/instaloader.py:624-630`). The default folder follows `XDG_CONFIG_HOME` (IL `instaloader/instaloader.py:38-39`).
- The requests for comments on the mobile path are signed with a token built from the `ds_user_id` and `sessionid` cookies (IL `instaloader/instaloadercontext.py:147-153, 779-786`).

---

## 7. Rate limits, as documented and as written in the source (question 6)

### 7.1 What the documentation says

- The tool keeps track of its own requests "to obey their rate limits". It assumes that it is the only thing using the account at that time, "neither the Instagram browser interface, nor a mobile app, nor another Instaloader instance is running in parallel", and that "no requests had been consumed when Instaloader starts". Restarting it "often within short time is prone to cause a 429" (IL `docs/troubleshooting.rst:11-21`).
- "If a request is denied with a 429, Instaloader retries the request as soon as the temporary ban is assumed to be expired." (IL `docs/troubleshooting.rst:27-31`).
- "Too many queries in the last time" is "not an error", but a notice from the tool's own counting (IL `docs/troubleshooting.rst:44-46`).
- `--comments` "requires an additional request ... for each post" (IL `docs/cli-options.rst:68-70`).
- `--abort-on` gives HTTP status codes "that cause Instaloader to abort, bypassing all retry logic", with the example `--abort-on=302,400,429` (IL `docs/cli-options.rst:332-339`).
- `--max-connection-attempts`: default 3; "Set this to 0 to retry infinitely" (IL `docs/cli-options.rst:317-321`).
- Process results 0 to 5 (IL `docs/basic-usage.rst:321-353`).

### 7.2 What the source does (reading)

- **Requests for one post's comments.** None when the count is 0. On the mobile path: one per page of comments, plus one for each reply thread whose replies are not all in the preview (IL `instaloader/structures.py:772-781, 793-809, 817-819`). The tool sets no page size there (`772-781`). On the web-query path: pages of 12 (IL `instaloader/nodeiterator.py:132-135`). The documentation's "an additional request" understates this for posts with many comments.
- **Before every request** it sleeps for a random time: `min(random.expovariate(0.6), 15.0)` seconds, about 1.7 seconds on average and never more than 15 (IL `instaloader/instaloadercontext.py:415-418, 569`).
- **Its own counting**, by kind of request (IL `instaloader/instaloadercontext.py:437-447`): all requests to `i.instagram.com`, which includes every comment and reply request of the mobile path, form one group. When 199 of them fall within the last 30 minutes, it waits until the oldest is 30 minutes and 18 seconds old (`1028-1033`). Other limits: 200 per 11 minutes for each kind of web query, 75 for other requests, 275 per 10 minutes for all web queries together (`968-976, 991-1014`). A wait longer than 15 seconds is announced with "Too many queries in the last time. Need to wait ..." (`1050-1054`).
- **After an HTTP 429** it prints: "Please do not run multiple instances of Instaloader in parallel or within short sequence. Also, do not use any Instagram App while Instaloader is running." (`1071-1073`). Then it sleeps until the oldest counted request of that group is 30 minutes and 18 seconds old (mobile group), or 11 minutes and 6 seconds old (other groups), and tries again (`567-568, 1016-1026, 1075-1082`). So one wait can last up to about 30 minutes, inside the tool's process. That waiting time then also holds back every other request (`1026`).
- **Attempts.** Three in all by default; after the last one the request fails with a connection error (`565, 591-594`; IL `instaloader/__main__.py:503-506`). For the comments of that post, see 4.6.
- **An answer whose `status` is not `ok`** counts as a failed attempt (IL `instaloader/instaloadercontext.py:586-587`).
- **Immediate stop without `--abort-on`:** an HTTP 400 whose message is `feedback_required`, `checkpoint_required` or `challenge_required`, "to stop producing more requests" (`494-505`); and a redirect to the sign-in page while signed in: "You've been logged out, please wait some time, recreate the session and try again" (`460-476`).
- **The counters live in memory** and start empty in every process (`943-947`).
- **`--max-connection-attempts 0`.** The loop in 4.16.1 is `range(1, max_connection_attempts + 1)`, which is empty for 0 and ends in an internal error (`565, 603`). The documentation's "retry infinitely" does not match. This was read, not run.
- **No switch sets a fixed pause or a limit on the number of comments.** A hidden switch only removes the random pause (IL `instaloader/__main__.py:502`). Other code can pass its own rate controller (IL `instaloader/instaloader.py:233`; IL `instaloader/instaloadercontext.py:927-941`; IL `docs/troubleshooting.rst:38-39`).

### 7.3 Users' reports (not maintainers' statements)

- Issue 2125, "Comments download have been limited to 50": the reason for the mobile path in 4.10.3 (also named in IL `instaloader/structures.py:769-770`).
- Issue 2635 (version 4.15): the mobile comments endpoint answered with a failure for posts with many comments, while posts with few comments worked. Closed as not planned.
- Issue 2526: "Login required to access comments of a post" after loading cookies. Closed as not planned.

---

## 8. Version, licence, requirements (question 5)

| Item | Value | Source |
|---|---|---|
| Current stable version | 4.16.1, uploaded 29 November 2026, 16:54 UTC. Not withdrawn. Nothing newer on the index; `4.16b1` and `4.16rc1` are pre-releases of 4.16. | package index; IL `instaloader/__init__.py:4` |
| Earlier dates | 4.10.3 on 12 January 2024; 4.11 on 18 March 2024; 4.16 on 26 October 2026 | package index |
| Licence | MIT | IL `setup.py:42, 59`; IL `LICENSE:1`; package index |
| Python | 3.10 or newer; listed for 3.10 to 3.15 | IL `setup.py:21-22, 49, 61-66`; package index |
| Out-of-date page | The installation page still says "at least version 3.8". | IL `docs/installation.rst:10-11` |
| Required dependency | `requests>=2.25`, the only one | IL `setup.py:24, 48`; package index |
| Optional | extra `browser_cookie3`: `browser_cookie3>=0.19.1` | IL `setup.py:25-27, 50`; IL `Pipfile:21-23` |
| Start | program `instaloader`, or `python -m instaloader` | IL `setup.py:51`; IL `instaloader/__main__.py:615-616` |
| Wheel | `instaloader-4.16.1-py3-none-any.whl`, 75,823 bytes, SHA-256 `b32f1b0ace9fc0ac78a7e4b75f2f26f440daa89a129ba07e88817bdfb4b3e38e`, at `https://files.pythonhosted.org/packages/08/f2/5ceb906ede1467d50c19f12170df106437f6ca83154b1cfa3897a993a06e/instaloader-4.16.1-py3-none-any.whl` | package index |
| Source archive | `instaloader-4.16.1.tar.gz`, 74,752 bytes, SHA-256 `5613cbe1bf1f24c19c955e3fd063ada9809ec442da76e9b4753bb1bf817d21ac` | package index |

browser_cookie3, needed only for `--load-cookies`: version 0.20.1; the index gives its licence as "lgpl", with no version of that licence and no classifier. It requires `lz4` and `pycryptodomex` everywhere, `jeepney` on Linux and `shadowcopy` on Windows. Its wheel is pure Python (17,229 bytes, SHA-256 `4b38bf669d386250733c8339f0036e1cf09c3d8e4d326fd507b9afb84def13d6`). `lz4` and `pycryptodomex` are compiled packages with a separate wheel for each platform (their index entries, read earlier in this task).

How this fits the worker:

- The worker asks for Python 3.12 or newer (base `services/media-worker/pyproject.toml:10`), which satisfies the tool.
- The worker already pins `requests==2.34.2` (base `services/media-worker/pyproject.toml:17-18`), which satisfies the tool's one requirement.
- gallery-dl is the precedent for a pinned wheel that is downloaded on first use and run as its own program (base `services/media-worker/ao_worker/toolpins.py:211-219`; base `services/media-worker/ao_worker/download.py:8-10`).
- The browser route would add browser_cookie3 and two compiled packages. None of them is among the worker's dependencies today (base `services/media-worker/pyproject.toml:13-26`). The app builds for three platforms (base `services/media-worker/ao_worker/toolpins.py:17`).

---

## 9. Where the design and the owner's answers differ from the sources

"Design" is records `docs/superpowers/specs/2026-12-03-instagram-stories-comments-design.md`. "Answers" is records `docs/review/owner-answers-2026-12-08.md`.

| # | The design or the answers say | The sources say | What follows |
|---|---|---|---|
| D1 | Comments are stored in "exactly today's shape", a list with `id`, `text`, `author`, `author_id`, `author_thumbnail`, `like_count`, `timestamp` (design `:18, :110`). | Instaloader writes a nested list with other key names (4.4). | The normalizer is needed. Mapping in 10.4. |
| D2 | The app's reader accepts an id only as a non-empty string or a safe whole number (base `packages/library/src/capture/comment-original.ts:23-26`). | The tool writes ids as JSON numbers (3.5). | Convert to strings in Python. Checks 13.2 and 13.3 show what happens otherwise: both ids are lost and the reply is unlinked. |
| D3 | One page of top-level comments, no replies (design `:105, :136`). | All pages and replies (3.1, 3.4). | Agrees with the owner's choice (answers `:69`) and the revised CM2 (answers `:140-142`). But a long reply thread is asked for once only (3.4), so "all replies" is not assured by the source. |
| D4 | "always one extra request for comments per post, plus one for details" (design `:105`); CM2 "two more requests" (design `:115`). | One request per page and per long reply thread (7.2). | Already replaced by the revised CM2 (answers `:142`; R1077). The tool's own documentation makes the same understatement (7.1). |
| D5 | "paced as today (2 s between requests)" (design `:105`; today's pacing at design `:16`; base `services/media-worker/ao_worker/download.py:412`). | The tool has its own random pause and counting, and no switch for a fixed pause (7.2). | The app cannot set the pace from the command line. |
| D6 | "If Instagram refuses, the post is kept without comments (CM7) and the run waits and pauses as for any refusal" (design `:105`); a run waits 60, 120, 240 s, then pauses (design `:16`). | After a 429 the tool itself sleeps up to about 30 minutes and retries, unless `--abort-on` is used (7.2). | Decide who waits (question 5). CM7's words "Instagram refused them" (design `:169`) do not describe a missing sign-in, a missing cookie library or a crash (4.6, 6). |
| D7 | "The count saved and the count Instagram reports (`comment_count`) are recorded, for CM6" (design `:110`). CM6: "{s} of {n} comments were saved: Instagram sends only the first part of a post's comments." (design `:168`). | The reported count is available (5.1). The reason in CM6 was true of the one-page tool. No source supports it for Instaloader (5.3). | The owner's later sentence covers "total unconfirmed" (answers `:144-146`). No approved sentence yet fits "fewer saved than reported" without the old reason, and CM6 says "comments" where the later sentence says "Comments and replies" (question 9). |
| D8 | "the tool borrows your browser's Instagram sign-in for that one capture; the app never stores it" (design `:5`). "Both designs below use the same sign-in; there is no second one." (design `:15`). | Instaloader reads the browser through browser_cookie3, a different reader from the one inside the two shipped tools (the design notes this at `:107`). Its command line always saves the session cookies to a file after a signed-in run and prints the account name (6). | Decide how the sign-in is supplied and what happens to the session file (questions 2 and 3). |
| D9 | The app offers chrome, firefox, safari, edge, brave (base `services/media-worker/ao_worker/download.py:46`). | All five are accepted by the tool's code (6). | No change. |
| D10 | Profile pictures: "(b) Keep it as the tool gives it" (answers `:71`; the question, design `:132`, was about the profile-picture address). Handover: "retain the supplied profile-picture address" (records `docs/handoff/HANDOVER-2026-12-15.md:41`). | The tool gives the address as `owner.profile_pic_url_hd`, and beside it the full name, the private-account flag and Instagram's whole record of the person (4.4). The app's cleaning step removes the query part of every stored web address (base `packages/library/src/capture/snapshot.ts:15-16, 59-71, 84`; base `packages/library/src/capture/link-capture.ts:595`). | Decide which of these fields are stored (question 7). |
| D11 | "How many comments Instagram puts in one page; neither yt-dlp nor instaloader sets it" (design `:177`). | True for the mobile path. The web-query path asks for 12 (3.1). | Small correction. |
| D12 | "browser_cookie3's licence" unknown (design `:181`). | The index says "lgpl" without a version, and it needs two compiled packages (section 8). | Feeds question 2. |
| D13 | One page was assumed, so size never mattered. | The reader refuses a comments file over 8 MiB or over 500,000 structural marks (base `packages/library/src/capture/comment-original.ts:80, 94, 140, 163-165`), about 55,000 rows of eight keys (check 13.4), and the screen shows 2,000 (base `packages/library/src/capture/saved-comments.ts:7`). The tool cannot limit the number of comments (7.2). | Decide what happens with very large posts (question 11). |
| D14 | Each capture stores a new, separate comments original (design `:18, :110`). | The tool merges into a file it finds (4.5). | Use a fresh folder for every run. |
| D15 | The reader also understands `parent` and `author_is_uploader` (base `packages/library/src/capture/comment-original.ts:43-44, 48`). | The tool's file has no parent key and no author mark (4.4). | `parent` comes from the nesting. An author mark would have to be worked out from the post's owner (IL `instaloader/structures.py:297-301`); see question 10. |
| D16 | What the design reports about Instaloader at `:107` (paging with a marker at `structures.py:765-821`, sign-in needed at `:833-834`, the documentation at `cli-options.rst:66-70`, browser_cookie3 at `__main__.py:19, 87-95`). | Confirmed at the tag. | None. |

Section H of the answers (R1077) sets three things, none of which the sources contradict: the setting starts off and needs a recorded reason (answers `:136-138`); the revised CM2, "Instaloader uses your signed-in account to request comments and replies. This can make many requests. Instagram may limit or suspend your account. Comments can include people's names and other personal information." (answers `:142`); and "Comments and replies saved: {count}. Some may be missing." for a known saved count with an unconfirmed total (answers `:146`). The second sentence of the revised CM2 matches 7.2. The tool's documentation adds one condition the notice does not mention: nothing else should use the account while the tool runs (7.1; question 6).

---

## 10. Invented examples

All names, numbers, addresses and texts below are invented. No value was copied from any account. The two comment IDs are larger than JavaScript's largest safe whole number, 9007199254740991, and also larger than a signed 64-bit number, 9223372036854775807. The times are 1 January 2026, 12:00:00 and 13:00:00 UTC. The first text contains one non-ASCII letter and one emoji; in the file they appear as `\u00f6` and `\ud83c\udf3f`.

Status words in the tables: **confirmed** means the source shows it; **assumed** means the source does not settle it.

### 10.1 Example A: one parent comment with one reply, in the tool's shape

Suggested file name, following the default pattern for an invented post created at 11:00:00 UTC: `2026-01-01_11-00-00_UTC_comments.json`. The text is exactly what the tool's writing rule produces (check 13.1): four-space indentation, ASCII only, no final line break.

```json
[
    {
        "id": 18000000000000000001,
        "created_at": 1767268800,
        "text": "Sch\u00f6n! Thank you for sharing \ud83c\udf3f",
        "owner": {
            "id": 90000000001,
            "username": "example_commenter_1",
            "is_private": false,
            "full_name": "Example Commenter One",
            "profile_pic_url_hd": "https://cdn.example.invalid/avatars/example_commenter_1.jpg?example_query=1",
            "iphone_struct": {
                "pk": 90000000001,
                "username": "example_commenter_1",
                "full_name": "Example Commenter One",
                "is_private": false,
                "profile_pic_url": "https://cdn.example.invalid/avatars/example_commenter_1.jpg?example_query=1",
                "example_extra_key": "invented"
            }
        },
        "likes_count": 3,
        "answers": [
            {
                "id": 18000000000000000002,
                "created_at": 1767272400,
                "text": "Agreed, a lovely picture.",
                "owner": {
                    "id": 90000000002,
                    "username": "example_commenter_2",
                    "is_private": false,
                    "full_name": "Example Commenter Two",
                    "profile_pic_url_hd": "https://cdn.example.invalid/avatars/example_commenter_2.jpg?example_query=1",
                    "iphone_struct": {
                        "pk": 90000000002,
                        "username": "example_commenter_2",
                        "full_name": "Example Commenter Two",
                        "is_private": false,
                        "profile_pic_url": "https://cdn.example.invalid/avatars/example_commenter_2.jpg?example_query=1",
                        "example_extra_key": "invented"
                    }
                },
                "likes_count": 0
            }
        ]
    }
]
```

This is the shape of the mobile path, the one with confirmed whole-number ids. A real post with only two comments would take the web-query path (3.1), whose shape is example A2. The file does not record which path was used, so the normalizer should accept both.

| Key | Presence | Type |
|---|---|---|
| top level: an array | confirmed (IL `instaloader/instaloader.py:422`) | confirmed |
| `id` (parent) | confirmed (IL `instaloader/instaloader.py:382`) | whole number confirmed for this path (IL `instaloader/structures.py:65`); the size of the number is invented |
| `created_at` | confirmed (IL `instaloader/instaloader.py:383`) | whole number of seconds confirmed (`383`) |
| `text` | confirmed (IL `instaloader/instaloader.py:384`) | string assumed: passed through unconverted (IL `instaloader/structures.py:67, 90`) |
| `owner` | confirmed (IL `instaloader/instaloader.py:385`) | object confirmed (IL `instaloader/structures.py:1116-1125`) |
| `owner.id` | confirmed (IL `instaloader/structures.py:1097`) | assumed: Instagram's `pk`, unconverted; it could be a string |
| `owner.username` | confirmed (IL `instaloader/structures.py:997, 1098`) | string assumed |
| `owner.is_private` | confirmed (IL `instaloader/structures.py:1099`) | true or false assumed |
| `owner.full_name` | confirmed (IL `instaloader/structures.py:1100`) | string assumed |
| `owner.profile_pic_url_hd` | confirmed (IL `instaloader/structures.py:1101`) | string holding a web address assumed |
| `owner.iphone_struct` | confirmed (IL `instaloader/structures.py:1102, 1123-1124`) | object confirmed: the tool reads keys from it (`1097-1101`) |
| `owner.iphone_struct.pk`, `.username`, `.is_private`, `.full_name`, `.profile_pic_url` | confirmed: the tool reads each directly (IL `instaloader/structures.py:1097-1101`) | assumed, as for the copies above |
| `owner.iphone_struct.example_extra_key` | an invented stand-in for the further keys Instagram sends, which the tool copies unread; their names are unknown | assumed |
| `likes_count` | confirmed (IL `instaloader/instaloader.py:386`) | whole number assumed: unconverted (IL `instaloader/structures.py:68-70`) |
| `answers` | confirmed (IL `instaloader/instaloader.py:388-392`) | array confirmed; `[]` when there are no replies |
| `answers[].id` | confirmed (IL `instaloader/instaloader.py:382`) | whole number confirmed on both paths (IL `instaloader/structures.py:786, 837`) |
| `answers[].created_at` | confirmed (`383`) | whole number of seconds confirmed (`383`) |
| `answers[].text` | confirmed (`384`) | string assumed (IL `instaloader/structures.py:788, 839`) |
| `answers[].owner` and its sub-keys | confirmed, the same six keys on this path (IL `instaloader/structures.py:789, 1096-1103`) | as for the parent's `owner` |
| `answers[].likes_count` | confirmed (`386`) | whole number assumed (IL `instaloader/structures.py:790, 841`) |
| no `answers` inside a reply; no parent key | confirmed (IL `instaloader/instaloader.py:381-386`) | |
| order of keys | confirmed (IL `instaloader/instaloader.py:382-392, 422-423`) | |
| `\u00f6` and `\ud83c\udf3f` instead of the characters | confirmed (IL `instaloader/instaloader.py:422-423`; check 13.1) | |

### 10.2 Example A2: the same thread in the web-query shape (partly assumed)

For posts reporting 1 to 12 comments. Confirmed: the six comment keys; the reply's `id` as a whole number (IL `instaloader/structures.py:837`); an `owner` with `username` and one of `id` or `pk` (IL `instaloader/structures.py:996-998`). Assumed: the parent's `id` being a string, the owners' `id` being strings, and the key `profile_pic_url`.

```json
[
    {
        "id": "18000000000000000001",
        "created_at": 1767268800,
        "text": "Sch\u00f6n! Thank you for sharing \ud83c\udf3f",
        "owner": {
            "id": "90000000001",
            "username": "example_commenter_1",
            "profile_pic_url": "https://cdn.example.invalid/avatars/example_commenter_1.jpg?example_query=1"
        },
        "likes_count": 3,
        "answers": [
            {
                "id": 18000000000000000002,
                "created_at": 1767272400,
                "text": "Agreed, a lovely picture.",
                "owner": {
                    "id": "90000000002",
                    "username": "example_commenter_2",
                    "profile_pic_url": "https://cdn.example.invalid/avatars/example_commenter_2.jpg?example_query=1"
                },
                "likes_count": 0
            }
        ]
    }
]
```

### 10.3 Example B: a reply whose parent is missing

**The tool's shape cannot say this.** A reply exists in the file only inside its parent's `answers`, and it has no parent key (4.4). If the parent is absent, the reply can only appear as a top-level entry, and nothing marks it as a reply. The tool's own writer expects that a reply can also turn up at the top level: it removes top-level entries whose `id` is found among the replies (IL `instaloader/instaloader.py:420-423`). When the parent is absent, that removal does not happen.

**B1, in the tool's shape.** The reply of example A alone. The key statuses are those of example A. The normalizer can only output it as a top-level row.

```json
[
    {
        "id": 18000000000000000002,
        "created_at": 1767272400,
        "text": "Agreed, a lovely picture.",
        "owner": {
            "id": 90000000002,
            "username": "example_commenter_2",
            "is_private": false,
            "full_name": "Example Commenter Two",
            "profile_pic_url_hd": "https://cdn.example.invalid/avatars/example_commenter_2.jpg?example_query=1",
            "iphone_struct": {
                "pk": 90000000002,
                "username": "example_commenter_2",
                "full_name": "Example Commenter Two",
                "is_private": false,
                "profile_pic_url": "https://cdn.example.invalid/avatars/example_commenter_2.jpg?example_query=1",
                "example_extra_key": "invented"
            }
        },
        "likes_count": 0,
        "answers": []
    }
]
```

**B2, in the app's flat shape**, for the reader test of the handover's step 2 (records `docs/handoff/HANDOVER-2026-12-15.md:55`): a row whose `parent` names an id that is not in the list. This is the app's format, not the tool's. The reader drops the link and keeps the row (base `packages/library/src/capture/comment-original.ts:60`; check 13.3).

```json
[
  {
    "id": "18000000000000000002",
    "parent": "18000000000000000001",
    "text": "Agreed, a lovely picture.",
    "author": "example_commenter_2",
    "author_id": "90000000002",
    "author_thumbnail": "https://cdn.example.invalid/avatars/example_commenter_2.jpg?example_query=1",
    "like_count": 0,
    "timestamp": 1767272400
  }
]
```

**B3, an ambiguous parent, in the app's flat shape.** Two rows share the parent's id, so the reply cannot be linked. The reader gives both duplicates new ids, `#0` and `#1`, and leaves the reply unlinked (base `packages/library/src/capture/comment-original.ts:42, 57-60`; check 13.3). The reading shows one way for this to arise in the tool's own files: a folder is reused, and the same comment was saved once with a string id and once with a number id, which the tool does not join (4.5). That the web-query path gives strings is assumed.

```json
[
  { "id": "18000000000000000001", "parent": "root", "text": "First copy.", "author": "example_commenter_1", "author_id": "90000000001", "timestamp": 1767268800 },
  { "id": "18000000000000000001", "parent": "root", "text": "Second copy.", "author": "example_commenter_1", "author_id": "90000000001", "timestamp": 1767268800 },
  { "id": "18000000000000000002", "parent": "18000000000000000001", "text": "Agreed, a lovely picture.", "author": "example_commenter_2", "author_id": "90000000002", "timestamp": 1767272400 }
]
```

### 10.4 A possible flat output for example A

This is a suggestion. The points marked "decision" are in section 11. Checked against a copy of the reader's rules: two rows, and the reply's `parentId` is exactly `18000000000000000001` (check 13.3).

```json
[
  {
    "id": "18000000000000000001",
    "parent": "root",
    "text": "Schön! Thank you for sharing 🌿",
    "author": "example_commenter_1",
    "author_id": "90000000001",
    "author_thumbnail": "https://cdn.example.invalid/avatars/example_commenter_1.jpg?example_query=1",
    "like_count": 3,
    "timestamp": 1767268800
  },
  {
    "id": "18000000000000000002",
    "parent": "18000000000000000001",
    "text": "Agreed, a lovely picture.",
    "author": "example_commenter_2",
    "author_id": "90000000002",
    "author_thumbnail": "https://cdn.example.invalid/avatars/example_commenter_2.jpg?example_query=1",
    "like_count": 0,
    "timestamp": 1767272400
  }
]
```

| Flat key | Read by the app's reader | From the tool's file | Note |
|---|---|---|---|
| `id` | yes (base `comment-original.ts:40`) | `id`, as a string of digits | Accept a whole number or a string of digits. |
| `parent` | yes (`43-44`) | For a reply, the `id` of the comment whose `answers` holds it. For a top-level comment, `"root"`, which the reader ignores (`44`) and the existing test data use (base `packages/library/src/index/comments-load.test.ts:91`). | Decision: `"root"` or no key. |
| `text` | yes (`39, 41`) | `text` | The reader skips a row without a string text (`39`). |
| `author` | yes (`45`) | `owner.username` | |
| `author_id` | yes (`46-47`) | `owner.id`, or `owner.pk`, as a string | |
| `timestamp` | yes, seconds as a number (`49-51`) | `created_at` | Already whole seconds. |
| `author_is_uploader` | yes (`48`) | not in the tool's file | Decision: work it out from the post's owner, or leave it out. |
| `author_thumbnail` | no | `owner.profile_pic_url_hd` on the mobile path | Answers `:71`. The query part is removed when the file is stored (D10). |
| `like_count` | no | `likes_count` | |

### 10.5 Invented post metadata for the totals tests

A cut-down `node`, in the layout of the plain metadata file (four-space indentation, sorted keys: IL `instaloader/structures.py:2465-2467`). Suggested name: `2026-01-01_11-00-00_UTC.json`.

```json
{
    "instaloader": {
        "node_type": "Post",
        "version": "4.16.1"
    },
    "node": {
        "__typename": "GraphImage",
        "code": "C0FAKEPOST1",
        "comment_count": 2,
        "edge_media_to_parent_comment": {
            "count": 2,
            "edges": []
        },
        "id": "3000000000000000001",
        "is_video": false,
        "media_type": 1,
        "owner": {
            "full_name": "Example Profile",
            "id": "90000000000",
            "username": "example_profile"
        },
        "pk": "3000000000000000001",
        "shortcode": "C0FAKEPOST1",
        "taken_at": 1767265200,
        "taken_at_timestamp": 1767265200,
        "user": {
            "full_name": "Example Profile",
            "pk": "90000000000",
            "username": "example_profile"
        }
    }
}
```

- Confirmed: the outer keys `node` and `instaloader` with `version` and `node_type` (IL `instaloader/structures.py:2444-2447`); the keys the tool sets, `shortcode`, `id`, `__typename`, `is_video`, `taken_at_timestamp`, `owner` with `id`, `username`, `full_name`, and `edge_media_to_parent_comment` with `count` and an empty `edges` (IL `instaloader/structures.py:292-301, 316-319`); the raw keys the tool requires, `code`, `pk`, `media_type` as a whole number, `taken_at`, `user.pk` (IL `instaloader/structures.py:285-298`); the name `comment_count` (IL `instaloader/structures.py:317`).
- Left out for brevity, though the tool always sets them: `display_url`, `video_url`, `video_duration`, `video_view_count`, `video_play_count`, `edge_media_to_caption`, `edge_media_preview_like` (IL `instaloader/structures.py:303-315`). A real `node` also holds whatever else Instagram sent (IL `instaloader/structures.py:291`); those keys are unknown.
- Assumed: that `pk`, `id` and `user.pk` are strings; that `comment_count` is a whole number.
- Variants for the cases in 5.5: `comment_count` 1 with `count` 1 (parent-only); `comment_count` 0 with `count` 0 (verified zero); no `comment_count` key with `count` 0 (zero without a count); `"comment_count": null` with `count` 0 (the same); `comment_count` 5 with `count` 5 (fewer than reported). In each the `count` value follows from the tool's rule `media.get("comment_count") or 0` (IL `instaloader/structures.py:317`).

### 10.6 Further cases worth a test, from the facts above

- The parent's `id` as a string of digits and as a number (3.5).
- An id of 9007199254740993, the first whole number JavaScript cannot hold (check 13.2).
- An `id` that is `true`, a fraction, negative, empty or absent. Python counts `true` as a whole number, so a plain "is it an int" test would turn it into the text `True` (check 13.7).
- `answers` absent or not a list; `owner` absent; `likes_count` `null` (4.4).
- A text with half of an emoji pair, such as `"\ud83c"` alone. Python reads it without complaint, but writing it as UTF-8 fails with "surrogates not allowed" (check 13.7), and the app's reader refuses text that is not valid UTF-8 (base `packages/library/src/capture/comment-original.ts:82`). The worker writes its comment files as UTF-8 without escapes (base `services/media-worker/ao_worker/download.py:568`).
- Private text must stay out of logs, error messages and test names. The tool's own output contains the account name and request addresses (4.6, 6).

---

## 11. Open questions (decisions for the coordinator or the owner)

1. **Command line, or a small wrapper around the tool's Python interface?** The command line gives the stable file of section 4, but it always writes a session file, prints the account name, merges old files and sleeps on a 429 (4.5, 6, 7.2). A wrapper could avoid these, and could also read Instagram's per-thread reply count (5.3), but it is new code that depends on the tool's inner parts.
2. **How does the browser's sign-in reach the tool?** `--load-cookies` needs browser_cookie3, whose licence the index gives only as "lgpl", and two compiled packages for each platform (section 8). The alternative is that cookies are obtained another way and handed over through the tool's Python interface (section 6). The owner chose the browser's sign-in only (answers `:72`).
3. **The session file.** The command line writes one after every signed-in run (6). Where may it be, and when is it removed, so that "the app never stores it" (design `:5`) stays true?
4. **One process for a whole profile run, or one per post?** The tool's counting starts empty in every process, and its documentation warns that frequent restarts lead to 429 (7.1, 7.2). Several posts can be given to one process (4.7).
5. **Who waits after a 429?** The tool, for up to about 30 minutes inside its process, or the app, with `--abort-on=429` and its own 60, 120, 240 seconds and pause (7.2; design `:16`)?
6. **A notice to keep Instagram closed elsewhere during a run?** The tool's documentation assumes it (7.1). It would be a new sentence on a screen, which needs the owner's approval.
7. **Which facts about a commenter are stored?** Today's shape has the user name, the account number and the picture address. The tool also gives the full name, the private-account flag and Instagram's whole record of the person (4.4). The owner's answer was about the picture address (answers `:71`).
8. **What counts as a verified total?** See 5.5. In particular: is a reported 0 a verified zero, although the tool then asks for nothing? Is equality of two numbers enough, given that the source only claims the count includes replies?
9. **Which approved sentence is shown** when fewer comments were saved than reported (CM6's reason no longer fits, D7), and when comments failed for a reason other than a refusal by Instagram (CM7, D6)?
10. **Details of the flat rows.** `parent: "root"` or no key for top-level rows; the order of rows; whether `author_is_uploader` is worked out from the post's owner (10.4).
11. **Very large posts.** The reader's limits are 8 MiB and 500,000 structural marks, and the tool cannot limit the number of comments (D13). Cut, refuse, or raise the limits?
12. **Is the tool's metadata file stored at all,** or is only the count taken from it? It holds Instagram's whole record of the post, whose keys are unknown (10.5; section 12, item 7).

---

## 12. Could not determine

1. The type of a top-level `id`, and the keys of `owner`, on the web-query path for posts reporting 1 to 12 comments. The source passes both through unread (3.5, 4.4).
2. The contents and value types of Instagram's record of a commenter (`iphone_struct`), and the type of `owner.id` (4.4).
3. How large real comment IDs are. None was fetched or copied. The examples use invented values above JavaScript's safe range, as the task asked.
4. Whether Instagram's `comment_count` includes replies, and how it treats hidden, filtered or deleted comments. Only the tool's one-line description says "including answers" (5.2).
5. How many comments the mobile endpoint puts in one page, and whether its single request for a reply thread returns every reply (3.4, 7.2).
6. Whether either comment endpoint works today with 4.16.1. Nothing was run. A user reported failures on the mobile endpoint in 4.15 (issue 2635), closed without a stated fix.
7. Whether the post metadata the tool saves contains comment previews or other commenters' data. The tool copies Instagram's whole record of the post (IL `instaloader/structures.py:291`); its keys are not in the source. Whether `node.iphone_struct` is present depends on the options used (IL `instaloader/structures.py:377-378`) and was not traced.
8. browser_cookie3: which version of the LGPL applies, and how it behaves on macOS. Its source was not read.
9. Whether a very long comment list can reach Python's limit on nested calls, since the tool opens one nested generator per page (IL `instaloader/structures.py:811-819`). Not tested.
10. Instagram's real limits. The numbers in 7.2 are the tool's own assumptions.
11. Which listings build post objects from mobile-app records, and so carry `node.comments` (5.1).
12. The five issue pages could not be read a second time (section 2).

---

## 13. Checks run in this task

No project test, build or install was run. No git command changed anything. No command was refused by a permission check. One network request was refused: a plain re-fetch of an issue page returned HTTP 403 and was not retried.

| # | Check | Result |
|---|---|---|
| 13.1 | Python 3.13, standard library only: example A rendered with `json.dumps(..., indent=4)`, the tool's writing rule. | ASCII only, 1,904 characters, no final line break. Read back with `json.loads`: both ids exact, of type `int`; the text is "Schön! Thank you for sharing 🌿". |
| 13.2 | Node, `JSON.parse` of `[18000000000000000001, 18000000000000000002, 9007199254740993, 9007199254740991]`. | Parsed as 18000000000000000000, 18000000000000000000, 9007199254740992, 9007199254740991. The first two are equal. Only the last is a safe whole number. The rule of the reader's `identifier()` returns nothing for the first three and keeps the string form. |
| 13.3 | Node, a plain-JavaScript copy of the reader's rules (base `packages/library/src/capture/comment-original.ts:23-77`), typed out for this check; not the project's test. | Flat output of 10.4: two rows, reply `parentId` `18000000000000000001`. B2: one row, no `parentId`. B3: ids `#0`, `#1`, and the reply unlinked. Number ids read by JavaScript: ids `#0`, `#1`, no link. |
| 13.4 | Python: the reader's counting rule applied to two flat rows of eight keys. | 18 marks, 9 per row; 500,000 / 9 is about 55,555 rows. |
| 13.5 | Python: a re-implementation of the tool's merge rule (IL `instaloader/instaloader.py:394-410`) on invented data. | A duplicate id keeps the older text and owner, takes the newer like count and joins the replies. `"5"` and `5` are not joined. |
| 13.6 | Python: `list.extend` with a generator that fails part-way. | The items already taken stay in the list. This is why an abort saves a partial file (4.6). |
| 13.7 | Python: `json.loads('"lone \\ud83c end"')`, then writing as UTF-8; `isinstance(True, int)`. | The lone half is kept; UTF-8 encoding fails with "surrogates not allowed"; a valid pair becomes one character. `True` counts as an `int`. |
| 13.8 | The text of `update_comments` at tags `v4.10.3`, `v4.11`, `v4.14.2`, `v4.15.5`, `v4.16.1`. | Identical in all five (same SHA-256 of the function's text). |
| 13.9 | `git ls-remote` for the tag; the package index entries; the two published documentation pages. | As given in sections 2 and 8. |
