# FR-821 and FR-824 fix round (tests only): report

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-821`, branch `fr-821-capture-temp`, base f534651, head **0c8d831** (one commit, the subject from the brief, the two trailers). No product code changed: `git diff --stat f534651..HEAD` shows only `packages/library/src/capture/browser-capture-sealed.test.ts` (53 lines changed) and `packages/library/src/transcript-segments-sealed.test.ts` (61 lines changed), 99 insertions and 15 deletions in all. Every mutation was applied alone and restored with `git checkout -- <file>`. `git status --short` is empty. Nothing pushed.

## Ruling 1 (M1): the "no work folder left" checks see a folder that is left
- Both `workDirs()` now list EVERY `capture-*` / `worker-edit-*` folder under the library's `.tmp`, except the crash test's own copy by its exact name (a `CRASHED` constant: `capture-crashed-fr821`, `worker-edit-crashed-fr824`). The `activeTemp` filter and its import are gone.
- I added the after-check `expect(await workDirs()).toEqual([])` to three tests that had no such check: FR-821 "joined to the downloaded post" and "the post's download fails", and FR-824 "a plain-text edit".
- Mutation **A4** (`fsp.rm(work…)` removed from the `finally` in `capture/browser-capture.ts`) is now killed: **6 failed**, 7 passed (13).
- Mutation **B5** (the same in `transcript-segments.ts:454`) is now killed: **5 failed**, 4 passed (9).

## Ruling 2 (M2): screenshot only, HTML only, HTML refused while the screenshot is kept
- I added one `it.each` test over three inputs in the first describe of `browser-capture-sealed.test.ts`. The third input is refused by the pre-scan: `<div>` repeated 2,100 times, deeper than the limit of 2,000.
- Each case is walked at the `createSource` seam, and the test asserts:
  - nothing in the clear, at the seam and after;
  - no work folder left;
  - the kinds stored;
  - `htmlNote`, which for the refused case is exactly "The page's HTML was not kept (too deeply nested); its screenshot was.";
  - each original is `encrypted`, its stored file does not hold the plain bytes, it decrypts to the PNG or to the stripped HTML, and its sha256 and size are those of the plain bytes.
- Mutation **A10** is now killed: **2 failed** (the screenshot-only case and the HTML-refused case), 14 passed (16). The mutation seals in `put` only when `key && (html || data !== png)`, so the screenshot is written unsealed when there is no HTML.

## Ruling 3 (M3): the text's encoding is guarded
- The pinned `EDIT` now carries a byte-order mark and the line "café, naïve, São João; 市场很热闹; 🎉; \uD800 alone" (accented letters, CJK, an emoji and a lone surrogate).
- Three tests changed because the pinned text changed. They were adapted, not loosened:
  - "a WebVTT edit": `readTranscript` returns the lone surrogate as U+FFFD. UTF-8 cannot hold a lone surrogate, and Node writes it as EF BF BD in a plain project too. The test now expects `EDIT` with that one substitution.
  - The two pins of the stored text now share one `STORED` literal. The byte-order mark is kept as stored.
  - The pinned hash `b91198ee…` is replaced by `STORED_SHA = 16425a8316c4ad77b3f83783b2c1e52cbb39f3f193f85a0750d9dad3e0105262`. I re-derived it from the unchanged code path: the plain project's stored file. I cross-checked it with an independent sha256 of the literal. The plain test now asserts `sha(raw) === STORED_SHA` and the encrypted test pins the same hash, so the two projects are tied to each other.
- New test: "text that is not ASCII: an encrypted project's stored version decrypts to exactly the bytes a plain project stores (same sha256)". It runs on one kit with an encrypted project and a plain project, for the vtt edit and for a txt edit with a byte-order mark and non-ASCII text.
- Mutation **B8** (`encryptBytes(…, Buffer.from(text, "latin1"))`) is now killed: **3 failed**, 7 passed (10).

## Ruling 4 (M4, M5): not built, as ruled.

## Wrong in the product
Nothing found. The lone surrogate stored as U+FFFD is ordinary UTF-8 behaviour, and the plain and encrypted paths do the same. I note it, but it is not a fault.

## Runs (foreground, nice -n 10, one at a time)
- `browser-capture-sealed.test.ts` x3: 16/16, 16/16, 16/16
- `transcript-segments-sealed.test.ts` x3: 10/10, 10/10, 10/10
- `browser-capture-fallback.test.ts`: 1/1
- `browser-capture-legal.test.ts`: 6/6
- `transcript-segments.test.ts`: 20/20
- `pnpm --filter @ao/library typecheck`: clean

Nothing was refused by a permission check. I created no scratch files.
