# Instagram picture-post comments and replies — T2 implementation plan

## Owner decisions and scope

- The owner chose Instaloader with all comments and replies, behind a switch in each project's rules that starts off and needs a recorded reason. Picture-post comments are fetched only with the browser's sign-in. The commenter's picture address is kept as the tool gives it. [Owner answers, B](../../review/owner-answers-2026-12-08.md#b-the-checks-page-as-pasted) · [Owner answers, H](../../review/owner-answers-2026-12-08.md#h-supplement--15-december-2026-utc)
- T1 built the switch and is verified at `e8beedbf` on `held/p2-picture-comment-governance`. [T1 plan](2026-12-15-picture-comment-governance.md)
- T2 converts the tool's output to the app's existing saved-comment format and says how complete a saved thread is. It is offline work with invented data. Picture-post comment capture stays off. Nothing in T2 runs the tool, signs in or changes a screen. [Handover](../../handoff/HANDOVER-2026-12-15.md)
- T2 follows the full process: tests first and seen failing, two independent adversarial reviews with planted faults, a fresh fixer, and a second look by the same reviewers. [Process](../../handoff/PROCESS.md)

## What the tool writes

The format study read Instaloader's source at tag `v4.16.1` without installing or running it. [Format study](../../review/instaloader-comment-format-2026-12-16.md)

- `--comments` writes one plain JSON file per post, `<name>_comments.json`: an array, indented by four spaces, ASCII only, with no final line break.
- A top-level comment has `id`, `created_at`, `text`, `owner`, `likes_count` and `answers`. A reply sits inside its parent's `answers` and has the first five keys. Replies are one level deep. A reply does not name its parent.
- **IDs are JSON numbers.** They are larger than JavaScript's safe whole numbers, so two different IDs become one number as soon as JavaScript parses the file, and the app's reader then unlinks the reply. The IDs must become strings in Python, before any JavaScript reads them. A top-level ID can also arrive as a string of digits on the tool's older path.
- `owner` holds the commenter's account number, user name and picture address. For posts with many comments it also holds the full name, a private-account flag and Instagram's whole record of the person.
- The file names no total. The post's reported count is in the post's metadata file as `node.comment_count`, present only when Instagram sent it. The tool's own field `node.edge_media_to_parent_comment.count` turns a missing count into 0. With a count of 0 or no count, the tool asks for nothing and writes no comments file.
- The tool's authors describe the count as including replies. Nothing in the source proves it, and the tool never compares what it fetched with the count.

## Contract

Two pure modules, joined by one shared fixture.

### Worker: `services/media-worker/ao_worker/instaloader_comments.py`

Standard library only. It reads no file, starts no program, uses no network, logs nothing and never changes its arguments. Nothing calls it until T3.

```python
def normalize_comments(raw: object, *, uploader_id: object = None) -> tuple[list[dict[str, object]], dict[str, int]]: ...
def comments_json(rows: list[dict[str, object]]) -> str: ...
def reported_comment_count(post_metadata: object) -> int | None: ...
```

- **Identifiers.** A whole number is written as its decimal digits. A string is kept unchanged when it is not empty, has no white space at either end and is not the word `root`. A `bool`, a fraction and every other value are unusable. The number `5` and the string `"5"` are the same identifier.
- **Rows.** `normalize_comments` raises `ValueError("comments are not a list")` unless `raw` is a list. It walks the top-level comments in order and writes each one followed at once by its replies. A row carries only these keys, in this order, each when its value is usable: `id`, `parent`, `text`, `author`, `author_id`, `author_is_uploader`, `author_thumbnail`, `like_count`, `timestamp`. A top-level row has `parent: "root"`. A reply has its parent's identifier as `parent` only when a row with that identifier is in the output.
- **Nothing else is copied.** The full name, the private-account flag, the verified flag, Instagram's whole record of the person and every unknown key stay out, at any depth.
- **Nothing readable is lost silently.** An entry whose text is not a string is left out and counted. An entry without a usable identifier is written without `id`, so its text is kept and the reader numbers it. A later entry with the identifier of a written row is left out as a duplicate, and its new replies link to the row written first.
- **Counts.** The second return value has exactly `parents`, `replies`, `unlinked_replies`, `without_id`, `dropped` and `duplicates`. They are numbers only, so no text or name can reach the post's metadata through them.
- **The file.** `comments_json(rows)` is exactly `json.dumps(rows, ensure_ascii=True)`: one line, ASCII only, no final line break. It is the whole content of a `.comments.json` file. ASCII escapes are deliberate: Python can parse half of an emoji pair but cannot write it as UTF-8.
- **The reported total.** `reported_comment_count` returns the raw `node.comment_count` when it is a whole number of at least 0, and `None` in every other case. It never reads the tool's own field. It says nothing about whether the count includes replies.

### Library: `packages/library/src/capture/comment-completeness.ts`

```ts
export type CommentTotalScope = "comments-and-replies" | "top-level-comments" | "unknown";
export interface CommentCountEvidence { saved: number; leftOut?: number; reported?: { total: number; scope: CommentTotalScope } }
export type CommentCompleteness =
  | { kind: "verified-none" }
  | { kind: "complete"; saved: number }
  | { kind: "partial"; saved: number; total: number }
  | { kind: "uncertain"; saved: number };
export function commentCompleteness(evidence: CommentCountEvidence): CommentCompleteness;
```

- A reported total is usable only when it is a safe whole number of at least 0 and its scope is exactly `comments-and-replies`. A total that counts top-level comments only, a total of unknown scope and a missing total verify nothing, even when they are zero.
- With a usable total: more than saved is `partial`; fewer than saved is `uncertain`; equal to saved is `complete`, or `verified-none` for zero, only when the rows left out are known to be exactly 0.
- The `kind` values are code identifiers. Which approved sentence a person reads for each is T4.
- The module is not exported from the package index in T2.

### Shared fixtures: `services/media-worker/tests/fixtures/instaloader-comments/`

- `thread.raw.json` is one invented parent comment with one invented reply in the tool's shape for posts with many comments.
- `thread.web.raw.json` is the same thread in the tool's older shape.
- `thread.rows.json` is the exact text the worker must produce for either input. The library's test reads the same file through `parseSavedComments`. The two sides cannot drift apart without a test failing.
- The two invented IDs, `17900000000000003` and `17900000000000005`, both become `17900000000000004` as JavaScript numbers.

## Tests first

1. **Worker.** `tests/test_instaloader_comments.py` pins the fixtures byte for byte, the type of every identifier, every rule above with a case that fails when the rule is broken, the fixed error message that holds no data, the half emoji pair, and the difference between a present zero and a missing count. The file fails at import before the module exists.
2. **Reader.** Four tests in `packages/library/src/capture/saved-comments.test.ts` pass the shared rows through `parseSavedComments`: two texts and the exact `parentId`; a missing parent; two rows sharing the parent's ID; and the same IDs as JSON numbers, which lose the link without an error. Each is seen failing against a deliberately wrong reader, which is then restored.
3. **Counts.** `comment-completeness.test.ts` distinguishes a verified total of two from a missing total and from a parent-only total of one, checks verified zero separately, and shows that a missing total gives no evidence of completeness.

## Left for T3 and later

- How the tool is installed, licensed, started, signed in, paced and stopped. The browser sign-in needs another library whose licence the package index gives only as "lgpl", and the tool's command line writes a session file after every signed-in run.
- Which scope a reported total receives, and where the count evidence is stored.
- Storing the converted file sealed and audited after the project's approval, the run's opt-in, a legal basis and permission to store identifiable data.
- Large threads against the reader's limits of 8 MiB, 500,000 structural marks and 2,000 rows shown.
- The search marker, which today is set only for the other download tool.
- The picture address: the store step cuts the query part from every stored web address.
- Every sentence a person sees (T4), the browser scenario and the owner's checks (T5).

## R1087 checkpoint — 16 December 2026 UTC

The contract above is decided and both halves are being built on separate branches from `e8beedbf`: the worker module on `wip/t2-normalizer-py` and the reader tests with the completeness function on `wip/t2-reader-counts`. The three fixtures are committed at `4d7dae20` on `held/p2-picture-comment-normalizer`, which will receive both halves after review. No product code has changed yet. Picture-post comment capture stays off. [R1087](../../handoff/LEDGER.md#r1087--the-t2-contract-the-tools-file-format-and-parallel-work-16-december-2026-utc)
