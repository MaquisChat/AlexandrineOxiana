# Stage 2, Task 3 — review (details from the page), build 1471cf1..9ebeedd

Status: DONE. `git status --short` in the worktree is empty at the end; every probe file removed by its exact name; nothing committed or pushed.

## Verdict

**READY WITH FIXES.** One Critical (C1: an impossible declared date makes the whole capture fail), one Important needing a ruling (I1: the declared first author and date reach an encrypted project's names and manifest; the test does not pin it), seven Minor. Every ruling of R862 is built as ruled; an import is unchanged (proved by probe against 1471cf1); the scan is bounded and fast; no page value reached a log or a path outside the source's folder.

## Findings

### Critical

**C1. A page that declares an impossible calendar date cannot be saved at all.** `capture/browser-capture.ts:258` takes `declared?.issued` straight into the draft; `extract/names.ts:56-62` (`ymd`) accepts any day 1–31 in any month, while the source model's `EdtfLite` (`core/src/model/text.ts:46-61`) refuses 30 February, 31 April, 29 February of a common year. `repo.createSource` then throws a ZodError, the service answers 400 "Some values are not valid." (`apps/library-service/src/errors.ts:246`), and neither the screenshot nor the HTML is stored. Probe (through `captureBrowserPage`): `citation_publication_date` "2019-02-30", `dc.date` "2021-04-31", `citation_publication_date` "2019/02/29" each THREW ZodError; "2020/02/29" was created. At 1471cf1 the same pages were saved (the page's date was not read). Real pages carry such dates (hand-typed CMS fields), and a hostile page can refuse its own capture with one tag. The import does NOT have this problem: it keeps a date only if `EdtfLite.safeParse(...)` succeeds (`import/resolve.ts:639`, also `find/runner.ts:996`). So the capture does not follow "the import's own rule" here. Also: when the extension gives a day, the bad declared date is still stored as `/issued` evidence ("2019-02-30", page-declared) and the recheck shows a conflict with a value that is not a date. Fix: take a declared date (and make its evidence) only when `EdtfLite.safeParse(issued).success`; add the three dates above as a test. (The extension's own `postedAt` "2019-02-30" throws the same way: pre-existing since before this task, `browser-capture.ts:258`/`:115`; worth the same one-line guard in the fix round, NEEDS A RULING only if the coordinator wants it kept out of this task.)

### Important

**I1 (NEEDS A RULING). In an encrypted project the page's declared FIRST AUTHOR and DATE reach the folder's and files' names, and so `manifest.json`, in the clear; the builder's sealed test checks only the title and the site.** The folder name is `{date} {creator} - {title} [{id}]` (`core/src/naming.ts:19,81`; `repo/sources.ts:561-581`): creator = the first creator's family, else literal, handle, given (`sources.ts:406`); date = the full `issued` for a webpage. Probe (encrypted project, title "Qzxtitle words", `citation_author` "Qzxauthor, Ana", date 2011-05-06, site "Qzxsite"): folder `2011-05-06 Qzxauthor - Qzxtitle words [c2qn]`, every original/derived file name starts with the same stem, and the project's `manifest.json` holds "Qzxauthor" and the title, not the site. So: title (its part before the first ": ", at most 100 bytes), first author's surname (at most 60 bytes), full date — yes; the site — never; other authors — never. Before this task a web page's folder read `<capture day> Unknown - <host/path>` unless the extension gave a handle. This is the same as an imported HTML file (and R32 speaks of "titles", R23/spec 4.4 of names pseudonymized when the project says so), so I read it as within the design, but the report's "the site's word (not in any name)" and the test leave the author's exposure unpinned. Options: (a) accept as R32 + import parity, and extend the sealed test with a rare surname and a date, asserting exactly where they appear (the names, the manifest) and nowhere else; (b) keep declared authors out of the folder name (e.g. folder creator only from the extension). Recommendation: (a).

### Minor (listed, not to be built unless the coordinator says so)

- **M1. The merge test never runs the merge's evidence branch.** `browser-capture-details.test.ts` "a capture that merges…" sends no `extracted`, so `if (evidence.length)` at `browser-capture.ts:232` is skipped. Mutation: adding the page's declared evidence inside that branch SURVIVED (16/16); a person would see, after re-saving a page whose source exists, page-declared evidence (and possibly a conflict) added to a source they may have edited. One line in the test (an `extracted: { caption }`) kills it (my variant that moved the declared evidence ahead of the `if` was killed).
- **M2. The `/creators` quote is the names as found, including names the reader then dropped** (`html.ts:84-92`: `declared.creators = names` before `parseName`/`keepCreators`). A quote "admin; Ana Lima" stands behind the value [Lima]. Harmless (the quote supports the value), a little misleading.
- **M3. The extension's handle beats the declared author, and the page's author stays as evidence: the recheck then shows `/creators` "conflict" and a review item is written** (`Projects/<p>/review/pending.jsonl`). Probe: handle "@x" + `citation_author` "Ana Lima". That is the plan's "the recheck flags a disagreement as today" (same for the date: extension day 2020-01-01 vs declared → "conflict"), so as designed; listed because for an ordinary web page with a handle the person gets a review item every time.
- **M4. The reader's own rules, inherited (same as an import, not new):** "Ana Lima and Bo Chen" and "Ana Lima; Bo Chen" in one tag become ONE creator (family "Chen", given "Ana Lima and Bo"); "World Bank" becomes family "Bank", given "World"; duplicates are kept (three times "Lima, Ana"); 600 tags give 500 creators; of several date keys the first present wins (`citation_publication_date`, `citation_date`, `citation_online_date`, `dc.date`, `dcterms.issued`, `article:published_time`), and an unreadable first one hides a good later one ("soon" then `dc.date` 2002-02-02 → no date); a year alone, a year and month, a time with a zone (the date as written, not converted) are kept; 9999, 0001 and +275760 give no date; month 13 gives the year only. A `<title>` inside an `<svg>` in the body is taken when the head has none (the scanner takes the first `<title>` anywhere in 512 KB); in a comment, a script or a template it is not (the stripper/scanner skip them).
- **M5. Lone surrogates in a title make the recorded folder name differ from the name on disk** (`"… \ud800 …"` recorded, `"… \ufffd …"` on disk). Pre-existing: the extension's caption does exactly the same (probed); the source still opens, rechecks and survives a reopen, no attention mark. Not new by this task; a page can now do it through `<meta>` as well as through what the extension reads.
- **M6. Zero-width characters survive into folder names** (bidi overrides are removed, `naming.ts:36`). Pre-existing naming rule; the caption could already.
- **M7. The bad declared date is also stored as evidence when the extension's day wins** (see C1): the fix for C1 removes it.

## Hostile pages (check 2), what happened

Through `captureBrowserPage` (unencrypted unless said): titles `../../x`, `/etc/passwd`, `a/b`, `a\b`, `C:\x`, `nul.txt`, `....` are refused by the import's title filter (they look like file names) and the address stays the title; `.hidden title` → folder `2026-11-10 Unknown - .hidden title [id]` (the date leads, so no hidden folder); "CON" → `_CON`; trailing dots/spaces dropped from the name; NUL → U+FFFD, other controls → spaces; `<script>…`, `<img onerror>` kept as characters in the title, `<>/` made `-` in the name; `&amp;amp;amp;amp;lt;` decoded exactly once; numeric entities for `<` decoded, for NUL/a surrogate/out of range → U+FFFD; newlines → spaces; "Head: tail" → folder title "Head". 100,000 `<meta>` tags: the stripper refused the HTML (only the screenshot stored), as before. The same key 10,000 times: the first taken (531 ms). `content` before `name`, unquoted, single-quoted with `"` inside, `>` inside a quoted value: read correctly. Declared values only after the 512 KB mark: none taken. For every case: nothing written outside the source's folder (other than the project's review queue in M3), nothing thrown except C1, nothing logged, the capture answered (100–600 ms).

## Mutation table (each alone, restored with `git checkout --` before the next)

| # | Mutation | Result |
|---|---|---|
| 1a | merge adds declared evidence inside `if (evidence.length)` | SURVIVED (M1) |
| 1b | merge adds declared evidence always | killed (1) |
| 2 | a social post takes declared values | killed (1) |
| 3 | `{ text: false }` dropped | killed (12+, the R847 counter) |
| 4 | `cutUnits` off by one | killed (3) |
| 5 | half-surrogate check removed | killed (1) |
| 6 | declared authors beat the extension's handle | killed (1) |
| 7 | caption beats the declared title | killed (1) |
| 8 | site order: citation_publisher before og:site_name | killed (3 in html.test; 0 in details) |
| 9 | dispatcher keeps `site`/`declared` | killed (1 in html.test; extract.test 0) |
| 10 | evidence provider "browser-extension" | killed (12) |
| 11 | quote not cut | killed (3) |
| 12 | `<title>` taken although a meta title exists | killed (3 + 2) |
| 13 | `declared.issued` set for a date that did not normalise | killed (1) |
| 14 | the site not made the container | killed (3) |
| 15 | declared date beats the extension's day | killed (1) |
| 16 | title quote = the folded title instead of the raw meta value | survived, equivalent (`fold` only collapses white space, which `clean` already did) |

## Runs (each alone, foreground, `nice -n 10`)

`src/extract/html.test.ts` 5/5; `src/capture/browser-capture-details.test.ts` 16/16 three times (14–16 s, steady); `browser-capture-text.test.ts` 16/16; `browser-capture-sealed.test.ts` 16/16; `browser-capture-legal.test.ts` 6/6; `src/extract/extract.test.ts` 43 passed, 2 skipped; `pnpm --filter @ao/library typecheck` clean. The four unedited test files: `git diff 1471cf1..9ebeedd` empty for them.

## What I could not check

The service's HTTP route end to end (I read the ZodError → 400 mapping, did not post); `server.test.ts` (not asked); the UI's display of page-declared evidence; a project with `pseudonymizeFileNames` (the folder's author would be a code there: read, not run); Windows file-system behaviour of the names.

## What the long titles do today (for the fix round's 500-unit cut)

- 10,000 characters: created in about 220 ms (baseline about 130 ms); the folder name is cut by the naming rule at 100 bytes with "…" (`naming.ts:88`), the files' names share that stem: names are safe today. `source.json` about 25 KB: the title is stored twice (the title and the evidence's value); with a different caption, three times (35 KB: the verification keeps both values). The index finds it.
- 500,000 characters (still inside the 512 KB scan): created in about 520–600 ms; folder and file names the same 100-byte stem; `source.json` 1.0 MB (1.5 MB with a caption conflict); indexed whole (search finds it). Nothing thrown, nothing logged.
- A million characters: beyond the 512 KB scan, the tag is never closed in the scanned part, so no declared title: the address is the title.
- The declared site is not cut either: a 400,000-character `og:site_name` became a 400,000-character container (source.json 800 KB), indexed. An author of 400,000 characters is held by the import's `MAX_NAME_CHARS = 2000`. So a 500-unit cut of the title and the site covers every field a page can make long; the names never needed it.

## Equivalence of an import (check 1)

A probe ran `extractMetadata(path, "text/html")` and `extractHtml(path)` of 9ebeedd against copies of 1471cf1's `html.ts` and `index.ts` on 14 HTML files of my own (citation, DC "and", author URL, impossible date, comments/scripts with titles, unquoted and single-quoted attributes, 300 authors, a 600,000-character title, numeric entities for NUL/surrogate/out of range, a 250 KB body, plain text, empty, 20,000 unclosed `<meta`, metadata after 512 KB): identical (`toEqual`, after dropping the new `site`/`declared` from the raw result). `packages/core`, the lockfile and package.json: untouched (`git diff --stat` empty).

## Time on the main thread (check 3)

`extractHtmlString(html, "page.html", { text: false })` on 29 adversarial inputs (unclosed `<meta`, runs of quotes, alternating quotes, spaces, `=`, nested `<`, `<a<`, `</`, `<!`, `<?`, unclosed comment, unclosed `<title`, 16 MB of `<title>`, 16 MB of meta tags, entity runs, a 512 KB date / author / colon title): the slowest was 16 MB of `<` at 119 ms (512 KB of `<`: 105 ms); everything else under 75 ms. The scan is bounded at 512 KB: the 16 MB inputs cost the same as the 512 KB ones. (The capture itself refuses HTML over 5 MB characters before this point, `browser-capture.ts:96`.) No finding.
