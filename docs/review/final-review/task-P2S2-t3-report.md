# Stage 2, Task 3 — details from the page: report

Worktree `.claude/worktrees/p2s2-t3`, branch `p2s2-t3-page-details`, base `p2s2-join` 1471cf1. Head **9ebeedd** (one commit). Not pushed.
Status: DONE_WITH_CONCERNS (two points for a ruling, below; the build follows the safe reading of each).

## What was built (Ruling R862)

- `packages/library/src/extract/html.ts:22-32` — `extractHtml(path)` reads the file (same 16 MB cap) and calls `extractHtmlString(html, basename(path))`.
- `html.ts:34-120` — `extractHtmlString(html, fileName, opts = {})`: the old body, unchanged in what it reads, plus:
  - `site` (`html.ts:101-102`): og:site_name, then citation_publisher, then dc.publisher (the meta map's cleaned values, as for every other key).
  - `declared` (`html.ts:76-102`): the meta value as found (entities decoded, `clean`ed, the same value the reader worked from) behind `title` (the meta title, or the `<title>` when it is the one taken), `creators` (the list of the key that gave them), `issued` (the raw value that normalised) and `site`; only those that gave a value; absent when none.
  - `opts.text === false` skips the body text (`html.ts:114-117`). See departure 1.
- `extract/types.ts:64-71` — `RawExtract.site?` and `RawExtract.declared?` (on `RawExtract` only, not `Extracted`).
- `extract/index.ts:93-94` — the dispatcher drops `site` and `declared` (as it drops `rawTitles`), so an import is unchanged.
- `packages/library/src/capture/browser-capture.ts:123-166` — `PAGE_DECLARED = { kind: "page-dom", provider: "page-declared" } as const`; `cutUnits` (≤ 500 UTF-16 units, a trailing high surrogate dropped); `pageDeclared(strippedHtml, at)` calls `extractHtmlString(stripped, "page.html", { text: false })` and makes one `FieldEvidence` per declared value (`/title`, `/creators` with quote = the names joined by "; ", `/issued`, `/container`), each `source: PAGE_DECLARED`, quote = the value as found cut at 500.
- `browser-capture.ts:250-289` (created path only): `declared = html && !social ? pageDeclared(html, at) : undefined`; title = declared title, else the extension's caption, else the address (as today); creators = the extension's handle if given, else the declared ones; `issued` = the extension's day, else the declared one; `container` = the site (`lang: "und"`, `original`); `fieldEvidence` = the extension's evidence followed by the page's. Still one `repo.createSource` and the existing `recheckSource`. The merge path (`browser-capture.ts:180-198`) is untouched: a merge changes no field and adds no page-declared evidence. Task 2's `startCaptureText` and everything of the text job: untouched.
- Nothing logs; no new dependency; lockfile unchanged; `packages/core` not touched.

## Tests (each seen failing first)

`packages/library/src/extract/html.test.ts` (new, 5): failed first with `extractHtmlString is not a function` (4 of 5; the dispatcher test passed before as a guard and stays one).
- extractHtmlString reads citation_*, Dublin Core, OpenGraph and <title> as extractHtml(path) does, plus site from og:site_name (five pages: `toEqual` between the two)
- site precedence; `declared` values (incl. a non-date → no issued and nothing declared for it; a value empty after cleaning → no value); `{ text: false }`; the dispatcher drops `site` and `declared`.

`packages/library/src/capture/browser-capture-details.test.ts` (new, 16). Every test counts `markupToText` on the main thread and requires 0 (R847), and spies the console. Failed first: all but the merge test (the merge test passed before as a guard, as it should) — `PAGE_DECLARED` undefined, titles from the address.
- the plan's tests 1–3 as written; test 4 as ruled: "the extension's caption and a different declared title: the declared one is the title, and the recheck shows a conflict" (asserts `verification["/title"].status === "conflict"` and both values with their sources; no name asserted); test 5 NOT written.
- added: only a `<title>`; caption kept with no declared title; the extension's author and date stay the draft's; **a merge changes none of the source's fields and adds no page-declared evidence**; a social post takes none (see NEEDS A RULING 2).
- R862 (3): a title of 10,000 characters (the title is exactly what `extractHtmlString` gives an imported file, 10,000 long; the quote 500); a quote never ends in half a surrogate pair (499 and 500 edges); tags and entities (`<b>Bold</b> claims &amp; "quotes" <i>x</i>` and `<img src=x onerror=alert(1)> Site` kept as characters, decoded once); control characters (become spaces in value and quote; a value of control characters only is no value); forty `citation_author` (all forty kept: the limit is `MAX_CREATORS = 500` in `extract/html.ts:19`, with `MAX_VALUES_PER_KEY = 200` for other keys and names cut at `MAX_NAME_CHARS = 2000`, `names.ts:11` — the import's own limits; the 200/500 cap is per key, in the 512 KB metadata scan); a `citation_publication_date` that is not a date (no `issued`, no `/issued` evidence).
- R862 (5) encrypted: rare words in the title and the site; after the capture (and its text job) and a WAL checkpoint, no file under the library, nor `library.sqlite`/`-wal`/`-shm`, holds them once the source's **folder name and its files' shared stem are masked** (Ruling R32: an encrypted project's folder and original file names keep their readable short title; the index's own raw-bytes tests mask the folder the same way, `index/index.test.ts:577`). The site's word (not in any name) is checked with no masking at all. Searchable from memory while unlocked; nothing after a lock; nothing logged.

## Departures from the plan / brief

1. **`extractHtmlString` has an optional third parameter `opts: { text?: boolean }`** (the plan's signature is `(html, fileName)`; two-argument calls are unchanged). Reason: Ruling R847 (3) — no page text is made on the service's main thread, and `browser-capture-text.test.ts` counts every main-thread `markupToText` call and requires none; reading the declared details with the body text would break both. The capture passes `{ text: false }`; only the 512 KB linear metadata scan (no DOM, as for every imported HTML file) runs on the main thread.
2. `declared` is a new optional field on `RawExtract` (not in the plan's Interfaces), needed for the quotes "as found"; dropped by the dispatcher like `rawTitles`.
3. The "quote, the raw meta value" is the value as the reader holds it: entities decoded and control characters / runs of white space made single spaces (`clean`). Not the attribute's bytes before decoding: an un-decoded quote would show `&amp;` to a person, and control characters would be kept. Say if the bytes are wanted.
4. The 10,000-character title is kept whole (the import's limits, as R862 (3) says; the extension's caption is cut at 500, the declared title is not). Only the quote is cut.

## NEEDS A RULING

1. **The 10,000-character title.** R862 (3) says the import's limits; the import has no length limit on a title (only the first 1,000 characters are examined by the title filter, `title-like.ts:164`). So a page can give a source a title of any length within the 512 KB scan. Options: (a) as built — the import's behaviour; (b) cut a declared title at 500 like the extension's caption (`browser-capture.ts:257`). Recommendation: (b) is cheap and matches the capture's own limit, but it departs from "the same limits as the import"; leave as (a) unless the coordinator prefers (b).
2. **A social post saved with the extension takes no declared details** (built: `!social` at `browser-capture.ts:253`). The plan's Decisions do not restrict to web pages; but an Instagram/TikTok page's og:title ("X on Instagram: …") would replace the extension's caption and its own og:site_name would become the container, a change to social posts the stage does not ask for (cf. Open point A for the text). Options: (a) web pages only, as built; (b) every page saved as its own source. Recommendation (a).

## What the later N7 task must change

- `packages/core/src/verify/checks.ts:396-403` (`sourceName`): return `"the details the page declares"` (N7) when `e.source.kind === "page-dom" && e.source.provider === "page-declared"`; the extension's own (`page-dom`, `browser-extension`) stays "the web page".
- Test to add, the plan's fifth: `sourceName({source:{kind:"page-dom",provider:"page-declared"}}) is N7; the extension's own stays "the web page"` — there is no `packages/core/src/verify/checks.test.ts`; the plan names it, the existing tests of `checks.ts` are in `packages/core/src/verify/verify.test.ts` (put it there, or create the file the plan names). And extend this task's conflict test (`browser-capture-details.test.ts`, "the extension's caption and a different declared title…") to assert the conflict sentence names N7: `Two sources disagree about the title: "What the extension read" (from the web page) versus "Markets & Morals in the Field" (from the details the page declares).`
- N7 is imported from `@ao/shared` if the stage puts its sentences there (Task 8 imports sentences from `@ao/shared`).

## New sentences a person reads

None.

## Runs (each alone, foreground, `nice -n 10`)

- `src/extract/html.test.ts`: 5 passed (5)
- `src/capture/browser-capture-details.test.ts` ×3: 16 passed (16), 16 passed (16), 16 passed (16) — steady (≈13 s each)
- `src/capture/browser-capture-text.test.ts`: 16 passed (16) — unedited
- `src/capture/browser-capture-sealed.test.ts`: 16 passed (16) — unedited
- `src/capture/browser-capture-legal.test.ts`: 6 passed (6); `-fallback`: 1 passed (1)
- `src/extract/extract.test.ts`: 43 passed | 2 skipped (45) — unedited
- import tests that read HTML through `extractMetadata`: `src/import/zotero-web.test.ts` 99 passed; `src/import/refman.test.ts` 148 passed; `src/import/bulk/bulk.test.ts` 134 passed
- `src/index/index.test.ts`: 61 passed (61)
- `@ao/library-service` `src/capture-queues.test.ts` (the browser capture route): 33 passed (33)
- `@ao/library-service` `src/server.test.ts` (also posts to `/capture/browser`): 168 passed | 2 failed | 1 skipped — the two failures are `POST /cite …` and `R390 (c): POST /bibliography …`: `/styles` answers no list because the citation styles were never fetched into this worktree (`packages/core/csl` holds only its licence files; `pnpm fetch-csl` not run: network and disk). Not related to this change (no capture or extract code on those routes).
- `pnpm -r typecheck`: all nine projects Done, exit 0.
- `git status --short`: empty.

## Found beside the brief

- An encrypted project's original and derived FILE names carry the folder's stem (`2026-11-10 Lima - A page about … .html.enc`) in `manifest.json`; with this task the declared title (instead of the address) reaches that stem. That is Ruling R32's accepted cost (readable short titles in an encrypted project's names unless names are pseudonymized), not new by this task, but now a page's declared title, not only its address, is what shows there.

## Fix round (Ruling R877)

Head **dac0c74** (one commit on top of 9ebeedd; not pushed). `git status --short` is empty.

### 1. C1: a declared value never makes the capture fail
- `capture/browser-capture.ts:153-176` (`pageDeclared`): a declared value is kept, and gets evidence, only if the source model's own check of its field accepts it. One the model refuses is dropped together with its evidence, and the page is saved as before. The checks, field by field:
  - **date**: `EdtfLite.safeParse` (`core/model/text.ts:46-61`), as the import does (`import/resolve.ts:639`). This is the only model check that can refuse a value the reader gives: `names.ts` `ymd` accepts day 1–31 in any month.
  - **title, site**: `MultiText` (the `value` is a free `z.string()`). They cannot be refused today; checked anyway.
  - **creators**: `Creator.array()` (free-string fields, role "author"). They cannot be refused today; checked anyway.
  - The checks on title, site and creators make sure that if the model is tightened later, a value is dropped instead of the page being refused.
- New tests in `browser-capture-details.test.ts:271-345`:
  - `2019-02-30`, `2021-04-31` and `2019/02/29` each give a saved source (HTML and screenshot stored) with no `issued` and no `/issued` evidence.
  - With the extension's `postedAt`, its day stays and the only `/issued` evidence is the extension's (M7).
  - `2020/02/29` is kept.
  - 300 seeded random pages (mulberry32; six parts of 50): titles, 0–3 authors, dates and sites made of control characters, lone surrogates, very long, empty, only spaces, and digits and punctuation in date shapes. Every page is created, nothing throws, nothing is logged, and every stored `issued` passes `EdtfLite`. Each piece of evidence's value equals the stored value, and every title and quote is at most 500 units.
- All of these failed first: the dates and five of the six fuzz parts threw ZodError, and M7 had the bad date's evidence.
- **Found beside the fix (not this task's code; not fixed):** the page cleaner refuses some of the random pages. parse5 8.0.1, inside `stripHtml`, throws `RangeError: Invalid code point 1114112` on two lone LOW surrogates in a row in an attribute value (`"\uDC00\uDC00"`, `"\uDFFF\uDC00"`, …). The page is then saved with its screenshot only and the existing generic note ("The page's HTML could not be processed, so only its screenshot was kept."), as before this task. The fuzz test accepts such a page only if `stripHtmlSnapshot` itself rejects the same HTML. Each part must still keep the HTML of at least 25 pages and take some declared values. A page with no screenshot would then be refused, also as before. This needs its own small item for the cleaner (for example, replace lone surrogates before parsing).
- The extension's own `postedAt` with an impossible day (pre-existing, review C1's last sentence) was not changed. The ruling did not ask for it.

### 2. R875: a declared title and site are cut at 500
- `browser-capture.ts:128, 158-159`: `cutUnits(x.title|x.site, DECLARED_TEXT_CHARS = 500)`. This applies in the capture only; `extractHtmlString` and the import are unchanged. The evidence's value is the cut value, which is also what is stored.
- The existing test was changed: "a title of 10,000 characters…" is now "a title and a site of 10,000 characters: each cut at 500 (R875), …" (`browser-capture-details.test.ts:200-214`).
  - The old lines `expect(titleOf(sf)).toBe(imported); expect(titleOf(sf)).toHaveLength(10_000);` and `expect(t!.value).toBe(imported)` now expect `imported.slice(0, 500)`.
  - A 10,000-character site was added: container, evidence value and quote are all 500.
  - The test still asserts that the reader gives the whole 10,000.
- New test (`:216-222`): a title and a site cut at 500 never end in half a surrogate pair.

### 3. I1: accepted under Ruling R32; the sealed test is extended
- `browser-capture-details.test.ts:352-415`. The page now declares the rare words `Qzxsurnamevk` (first author's surname) and `Qzxsecondvk` (second author's name), plus the date 1987-06-05.
- Premise: the title word, the surname and the date are in the folder's stem; the second author's name is not.
- With the folder and the stem masked, no file and no index file holds any of the five values.
- With no masking at all, the site and the second author's name are in no file, index files included.
- The surname and the date appear in the clear only in `manifest.json` or `library.sqlite*` (the index's folder column).
- No product change.

### 4. M1: the merge test runs the merge's evidence branch
- The merge test (`:169-185`) now sends `extracted: { caption }`. It asserts that the source's earlier evidence is unchanged and that exactly one piece of evidence is added: `/title`, from the extension (browser-extension). It still asserts no page-declared evidence. The old line `expect(sf.fieldEvidence).toEqual(post.fieldEvidence)` was replaced by these two assertions.

### Mutations (each alone, restored with `git checkout --`)
| # | mutation | result |
|---|---|---|
| 1 | declared date taken without `EdtfLite` (`issued = x.issued`) | KILLED: 10 tests (3 dates, M7, 6 fuzz parts) |
| 2 | title not cut (`title = x.title`) | KILLED: 7 tests (both cut tests, 5 fuzz parts) |
| 3 | site not cut (`site = x.site`) | KILLED: 2 tests (both cut tests) |
| 1a | the page's declared evidence added inside the merge's `if (evidence.length)` | KILLED: the merge test |

### Runs (each alone, foreground, `nice -n 10`)
- `src/capture/browser-capture-details.test.ts` ×3: 28 passed (28) each time (about 91–103 s; the fuzz test takes most of it).
- `src/extract/html.test.ts`: 5 passed (5).
- `src/capture/browser-capture-text.test.ts`: 16 passed (16), unedited.
- `src/capture/browser-capture-sealed.test.ts`: 16 passed (16), unedited.
- `pnpm --filter @ao/library typecheck`: exit 0.
- `git status --short`: empty.

Not built (as ruled): M2 to M6.

## Follow-up (Ruling R879)

Head **a1a0aa7**, one commit on top of dac0c74, not pushed. `git status --short` is empty.

### What changed
- `capture/browser-capture.ts:113-121` adds `extensionDay(ex)`. It takes the `YYYY-MM-DD` of `postedAt` and keeps it only if `EdtfLite.safeParse` accepts it. Otherwise it returns undefined, as if the extension had given no date.
- One rule is used in both places that read the extension's day:
  - `pageEvidence` (`:129`): the extension's `/issued` evidence. This evidence is used on both paths.
  - The created path's draft (`:281`): `extensionDay(ex) ?? declared?.issued`. When the extension's day is refused, a valid declared date of the page becomes the date, with its own page-declared evidence.

### The merge path
- A bad `postedAt` could not refuse a merge. `FieldEvidence.value` is `unknown`, and the merge does not change `issued`.
- It did damage the merged source, though: it stored `/issued` evidence "2019-02-30" from the extension. The new merge test showed this before the fix.
- The merge now adds no `/issued` evidence for a bad day. Its other evidence, such as the caption, is added as before.

### Tests
New tests are in `browser-capture-details.test.ts`, describe "Ruling R879". All four failed first: three with ZodError and the merge test on its `/issued` evidence.
- A web page with `postedAt` 2019-02-30T10:00:00Z: HTML and screenshot stored, no `issued`, no `/issued` evidence.
- A social post with the same `postedAt`: the same result.
- The same web page with a valid declared date 2018-07-09: it takes that date, and its only `/issued` evidence is page-declared.
- A merge with the bad `postedAt`: the source's date and `/issued` evidence are unchanged, and only the caption's `/title` evidence is added.

The existing tests with a valid `postedAt` were not edited and still pass.

### Mutation
I removed the check (`return day;`). It was restored with `git checkout --`. All four new tests then failed.

### Runs (each alone, `nice -n 10`)
- `browser-capture-details` ×2: 32 passed (32) both times.
- `browser-capture-text`: 16 passed.
- `browser-capture-sealed`: 16 passed.
- `browser-capture-legal`: 6 passed.
- `pnpm --filter @ao/library typecheck`: exit 0.
