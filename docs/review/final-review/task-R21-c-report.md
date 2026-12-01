# Round 21, batch C — report (FR-624, FR-627, FR-695, FR-628, FR-629)

Branch `r21-c-parsers`, worktree `.claude/worktrees/kg-3a`, base 7a7125e. Head **839f8ef**. Five commits, one per item, nothing pushed, `git status --short` empty.

| Commit | Item |
|---|---|
| 4d291e4 | FR-627 sidecar value scan |
| eb3b780 | FR-624 @comment line in the report |
| f5e71e3 | FR-695 numbers in titles |
| 3eeff89 | FR-628 test |
| 839f8ef | FR-629 test |

## FR-627: the sidecar `.bib` reader's value parser and escapes
**What I found:** the fault still held. `sidecar.ts` `parseBibtex` had its own braced and quoted value loops, and neither knew about backslashes. So `title = {Sets \} and Braces}` ended at `\}`, and the DOI after it was lost with no doubt given.

**What I built:**
- The export reader's braced and quoted value scan moved, unchanged, into `bib-blocks.ts:98` as `scanBibValue(src, at, lim) → { value, next }`. It keeps the backslash rule, nested braces, the stray "}" that ends an unclosed quoted value, and the "do not step past that brace" rule.
- `refman.ts:627` now calls it. The export reader's 142 tests pass untouched.
- `sidecar.ts:219` uses it for `{…}` and `"…"` values. Bare values (numbers and macros) are read as before.

**Tests** (`sidecar.test.ts`, describe "FR-627"):
- `\}` in a braced title and `\"` in a quoted title, each followed by a DOI: both fields are read, with no doubt. **Seen failing first:** the DOI was undefined.
- A value that is truly unclosed still gives the doubt it gives today: `eof`, and `cut` when an entry follows. This test passed before the change too; it is a guard.

## FR-624: an unclosed `@comment` drops entries with no word in the report
**What I found:** the fault still held. An unclosed `@comment` is cut at the next entry line, so those entries ARE imported. The loss happens only when a stray "}" later closes the comment: everything in between is then a comment.

**What I built:**
- `refman.ts:684` `entryLikeLines` counts lines inside each `@comment` block that look like entries. That means "@" first on the line (after spaces or tabs), letters other than comment, string or preamble, optional spaces or tabs, then "{" or "(". The count is linear, and comment extents never overlap.
- `parseBibtexEntries(src, note?)` gives one summed note at the end of the file (`refman.ts:670`, sentence at `:674`).
- `exportAdapter`'s `parse` now receives a `note` callback (`refman.ts:438`). It collects the notes and passes them to `ctx.note` only after the whole file has parsed (`:457-464`). An unreadable export therefore never carries the note.
- `ctx.note` is the same channel the other report lines use, so the line appears in three places:
  - the dry run's `ScanSummary.notes`;
  - the batch report's `notes` (report.json and report.md);
  - the command line, which prints both (`apps/cli/src/commands/import.ts:116,194`).

**Tests** (`refman.test.ts`):
- The entry's case: an unclosed comment, two entries, a stray "}", then an entry. The keys read are a and d, and the line says 2.
- The singular sentence, and a count summed across two comments.
- A comment with no entry-like line adds nothing: free text, `@comment{`, `@string{`, `@preamble{`, "@" in the middle of a line, "@jdoe wrote back".
- An unclosed comment that is cut at the next entry: its entries are imported and nothing is said.
- Through the Bulk Import engine: the line is in the dry run's notes and in the batch report's notes.

**Seen failing first:** the three positive tests failed with `expected [] to deeply equal [...]`. The two "nothing" tests passed before and are guards.

**New researcher-visible sentences, word for word:**
- "N lines inside a @comment look like entries; they were not imported."
- "1 line inside a @comment looks like an entry; it was not imported."

## FR-695: titles that differ by one number agree
**What I found:**
- The import's `AGREE = 0.9` (`resolve.ts`) and core's corroboration used the same rule: `titleSimilarity ≥ 0.9`. Core applies it in three places:
  - `checks.ts` `agree()` (independent agreement);
  - `matchDraft()` "near";
  - the DOI check's "verified" in `checkIdentifier`.
- Both places let "…Volume 1" and "…Volume 2" agree.

**What I built:** one function in core, `packages/core/src/verify/evidence.ts`, exported from `@ao/core`:
- `titleNumbers` (:100) lists a title's numbers after `normalizeTitle`:
  - every run of digits anywhere, with leading zeros dropped ("2nd" gives 2, "covid19" gives 19);
  - a roman numeral or a spelled-out number (one to twelve, first to twelfth) only directly after a volume word (volume, vol, part, pt, book, number, no, issue, edition, band, teil, tome, tomo, parte).
- `titlesAgree` (:119) means similarity ≥ `TITLE_AGREE` (0.9, :70) **and** the same sequence of numbers.

Where it is used:
- **Core, `checks.ts`:** `agree()` and `matchDraft()` for `/title`, through `similarEnough` (:193). `/container` keeps plain similarity, because the ruling speaks of titles. The DOI check (:355) is verified only when the titles agree by this rule or the lookup's title is in the document text.
- **Import, `resolve.ts`:**
  - `embeddedAgainstReference`: "same" now needs `titlesAgree`. A pair at or above 0.9 whose numbers differ is "other" (a conflict), never "part".
  - The identifier lookup's agreement and its reference-title confirmation.
  - Both title-search acceptances (file name + lookup, and the title search).
  - `AGREE` is removed in favour of the core function.

**What a pair whose numbers differ now gets:**
- In core's checks: a trusted source's title is "differ", so `/title` is a **conflict** (review). Before, it was "differs slightly" (unverified). Two such sources do not corroborate each other.
- DOI check: the similarity stays between 0.6 and 0.9, so it is **unverified** ("only partly matches"). Before, it was verified.
- Import, identifier lookup: a **title conflict**: the item keeps its own values and goes to review at 0.6. Before, it was a near match, or the identifier was accepted when it came from the reference.
- Import, title search: **not taken**. Before, the search result's title replaced the file's.

**Tests:**
- Core (`verify.test.ts`, "FR-695"): pairs that agreed before and do not now; pairs that must still agree; the number extraction; corroboration giving a conflict; the DOI check giving unverified.
- Library (`resolve-titles.test.ts`, "FR-695"):
  - a title search answering with the next volume is not taken;
  - the same title with another dash and case is still taken;
  - Zotero "…Volume 1" against embedded "…Volume 2", and against the title with no volume: a conflict.

**Seen failing first:**
- core corroboration: unverified instead of conflict;
- core DOI: verified instead of unverified;
- library title search: the title was replaced by "Volume 2".

I wrote the pure-function tests together with the function, so they did not fail first. The library "Zotero" case already passed once core was changed, because the embedded title is recorded either way; it stays as a guard.

| Pair | Before | After |
|---|---|---|
| "…Northern Provinces, Volume 1" / "…, Volume 2" (sim 0.917) | agree | do not agree |
| "…, Vol. II" / "…, Vol. III" | agree | do not agree |
| "Annual … Report 2019" / "… Report 2020" (0.909) | agree | do not agree |
| "…, Part One" / "…, Part Two" | agree | do not agree |
| "…, Book Three" / "…, Book Fourth" | agree | do not agree |
| "…, Volume 1" / the same title with no volume (0.909) | agree | do not agree |
| "… – Volume 2" / UPPER CASE "… - volume 2" | agree | agree |
| "COVID-19 and the Labour of Care…" both sides (case and dash differ) | agree | agree |
| "…, Volume 2: Sources" / "…, Volume 2" (subtitle cut after the same numbers, 0.96) | agree | agree |
| "Elizabeth II and the Making of…" both sides | agree | agree |
| "Elizabeth II and the Making of…" / "Elizabeth and the Making of…" (0.952) | agree | **agree**: "II" follows no volume word, so neither title has a number and similarity decides |
| "…Twentieth Century in Northern Italy" / "…in Southern Italy" (0.909) | agree | agree: out of reach of this rule, as ruled; no word list invented |

## FR-628 (a test)
`in-library.test.ts`: a Zotero data folder that HOLDS the library, named `<folder>#library=2`, is refused whole with the folder's sentence at the dry run and at the start. Nothing is changed.

**Proved:** I removed the strip in `refuseLibrarySource` (`run.ts:194`) and the test failed (another error was thrown, not the folder's refusal). Then I restored it.

## FR-629 (a test)
**The seam:** the neighbouring test file already mocks `../fs/inside-library.js` (the `vi.mock` with `hooks`). The module's functions take a `StatId` stand-in, and the R368 d tests use one (`statWith`). I extended that same mock: when the test sets `hooks.stat`, `folderId` and `onFolderPath` use it for calls that pass no `stat`, which is exactly the import's own calls in `libraryFileTest`. `hooks.stat` is reset in `afterEach`. No product seam was added.

**The test:** in a folder import, a file under a folder whose device and inode (by the stand-in) are the library's is not imported, though its name is outside the library.
- Dry run: `unreadable` carries `IN_LIBRARY_TEXT.file`.
- Start: 2 items, 1 failed with that reason; the other file is imported.

**Proved:** I removed the `onFolderPath` check in `libraryFileTest` (`run.ts:244`) and the test failed (`unreadable` was empty). Then I restored it.

## Existing tests changed
None were changed in what they assert. `in-library.test.ts` gained a `stat` field in its existing `hooks` and two pass-through wrappers in its existing `vi.mock`; every earlier test in the file passes unchanged (34/34).

## NEEDS A RULING
1. **FR-695, the "part" ways of agreeing (R410) are below the threshold and do not look at numbers.** Example: Zotero "A Social History of England, Volume 2" and an embedded "A Social History of England" (similarity under 0.9) still agree as a running head or a cut-off title. A pair at or above 0.9 whose numbers differ is never "part": I made it a conflict, following the ruling's "also when one title has a number and the other none".
   - Options: (a) leave the part rules as they are (built); (b) also require the numbers in the shorter title to be the longer one's numbers up to the cut.
   - Recommendation: (a). The R410 part rules were ruled on their own, and a running head often leaves the volume out.
2. **FR-695, "2nd edition" and "Second Edition" now disagree.** The rule counts a spelled number only AFTER a volume word, so "Second Edition" has no number. Such a pair is a conflict for the researcher to settle by hand; R425 M3 already accepts edition spellings as "the safe side". Recommendation: accept.
3. **FR-695, the DOI check (`checkIdentifier`) also uses the rule.** It is the same 0.9 title agreement, and without the rule a DOI for "Volume 2" was "verified" for a "Volume 1" record. If the ruling meant only the corroboration in `agree()` and `matchDraft()`, this one line can be reverted. Recommendation: keep.

## Found in the code that the brief did not expect
- **Sidecar titles keep their LaTeX:** `parseBibtex` strips braces but does not decode LaTeX. A title with `\}` now reads "Sets \ and Braces" (the backslash stays). That is the sidecar's existing text cleaning (it also leaves `{\"o}` as `"o`), unlike the export reader's `latexToText`. Left as is.
- **Mixed `@comment` and entries:** an export whose only entries are inside a `@comment` is still "unreadable: no references" as before, and in that case the comment line is not given.
- **Other title similarities not changed:** core's `dedupe.ts` (`FUZZY_THRESHOLD` 0.92, likely duplicates) and `library/src/find/reference.ts` and `find/search.ts` compare titles by similarity without the number rule. A Volume 1 and a Volume 2 can still be flagged as likely duplicates. Not named by the item.
- **Old brief step not done:** `impl-common-reader.md` asks to merge `claude/pdf-reader-highlights` first. I took the round 21 common brief's base (7a7125e) as binding and merged nothing.

## Runs (last summary line of each; all at `nice -n 10`, single files)
- @ao/library `src/import/sidecar.test.ts`: Tests 19 passed (19)
- @ao/library `src/import/refman.test.ts`: Tests 147 passed (147)
- @ao/library `src/import/resolve-titles.test.ts`: Tests 27 passed (27)
- @ao/library `src/import/in-library.test.ts`: Tests 34 passed (34)
- @ao/library `src/export/refman-export.test.ts`: Tests 21 passed (21)
- @ao/library `src/import/attach.test.ts`: Tests 69 passed (69)
- @ao/library `src/import/bulk/bulk.test.ts`: Tests 103 passed (103)
- @ao/library `src/import/bulk/bulk-abandon.test.ts`: Tests 50 passed (50)
- @ao/core `src/verify/verify.test.ts`: Tests 114 passed (114)
- @ao/core `src/import/import.test.ts`: Tests 30 passed (30)
- typecheck @ao/core: clean; typecheck @ao/library: clean

No permission check refused anything. I created no scratch files.

## Fix round (R766)

A fresh implementer took over the branch at 839f8ef. Each finding mended follows the coordinator's ruling. There is one commit per finding, nothing is pushed, and `git status --short` is empty.

| Commit | Finding |
|---|---|
| 640e990 | I1: the part ways of agreeing come before the numbers |
| 5f6af41 | M1: "Vol.II" glued, and digits of every script |
| a336974 | M2: a roman numeral after a volume word only from I to XXXIX |
| 822592f | M3: a test for the identifier lookup |
| 73fd7b0 | M4: the @comment line after the unreadable reason |
| (none) | M5 accepted; M6 not built (more than one call); M7 accepted |

### I1: numbers differ, but one title is a part of the other
- **Change:** `packages/library/src/import/resolve.ts:148-153` `embeddedAgainstReference`. The line that returned "other" for every pair at or above 0.9 whose numbers differ is removed. Such a pair now goes on to the R410 part ways (the title without its subtitle, a run of real words, the reference without the subtitle). It is "other" (a conflict) only when none of them holds. The `TITLE_AGREE` import, now unused, is gone.
- **Existing test changed:** in `resolve-titles.test.ts`, the test "an embedded title with another volume than the reference manager's is a conflict, not the same title" has a `cut` sub-case: the bare title against "…, Volume 1". It is now "part": it agrees (`expectAgrees`) and is not recorded (title evidence is `["zotero"]` only). Before, it was a conflict. The ruling asked for this change.
- **New tests** (`resolve-titles.test.ts`, describe "FR-695"):
  - The review's table, rows that must agree, through `resolveItem` with a Zotero record:
    - "The Making of the Modern Commonwealth: 1945–1965" against the same without the dates (0.909);
    - "The Making of the Commonwealth: 1945–1965" (0.889);
    - "World Development Report 2019" against "World Development Report" (0.857);
    - "Annual Report on Migration and International Protection Statistics 2018" without the year (0.941).
    
    Each agrees and is not recorded. **Failed first:** rows 1 and 4 (the two at or above 0.9) were conflicts. Rows 2 and 3 passed before and are guards.
  - The table's row that **stays a conflict:** "World Development Report 2019: The Changing Nature of Work" against "World Development Report: The Changing Nature of Work". The year sits inside the title, so the embedded title is not a prefix of the reference, not a run of whole words in it, and not the reference without its subtitle. No part way holds and the numbers differ.
  - At or above 0.9, numbers differ, neither title a part of the other: a conflict. The pairs are "…Northern Provinces, Report 2019" against "…, Report 2020", and "…, Volume 2" against "…, Volume 1". This guards the new path; it passed before and after.
- **What the researcher sees:** no sentence changes. The five reviewed pairs are back to how they were before this batch: four agree, and the fifth was a conflict before and still is.

### M1: numbers written in other ways
- **(a) A volume word glued to its numeral.** `packages/core/src/verify/evidence.ts:84` `GLUED_VOLUME_WORD`, used at `:115`, adds a space after a volume word that is followed directly by a full stop and a letter or digit. This happens on the original text, before `normalizeTitle`. So "Vol.II" is read as "Vol. II" and "No.three" as "No. three".
- **(b) Digits of every script.** `evidence.ts:119` matches `\p{Nd}+`, and `digitValue` (`:87`) reads each digit by its value. Unicode's decimal digits come in runs of ten, each starting at zero, so the value is the digit's distance from the start of its run, modulo 10. "Has a digit" (`:120`) is `\p{Nd}` too.
- **Tests** (`verify.test.ts`), each **seen failing first:**
  - "R766 (M1 a)": these pairs differ: "Vol.II" / "Vol.III", "No.3" / "No.4", "pt.1" / "pt.2", "Pt.IV" / "Pt.VI". These agree: "Vol.II" / "Vol.2" and "Vol.II" / "VOL.II". `titleNumbers("Vol.II, No.three, pt.iv")` is ["2","3","4"]. The test failed first on "Vol.II" / "Vol.III".
  - "R766 (M1 b)": "٢٠١٩" / "٢٠٢٠", "२०१९" / "२०२०" and "٢٠١٩" / "2020" differ. "٢٠١٩" / "2019", "२०१९" / "2019" and "٢٠١٩" / "२०१९" agree. Bengali "০০৭" is 7. The test failed first because `titleNumbers("Report ٢٠١٩")` returned [].

### M2: words read as roman numerals
- **Change:** `evidence.ts:80-82`. After a volume word, a roman numeral counts only when it is well formed, from I to XXXIX, using the letters i, v and x only (`/^x{0,3}(?:ix|iv|v?i{0,3})$/`). The doc comment at `:108` says so.
- **Test** "R766 (M2)" (`verify.test.ts`), **seen failing first** ("parte di" read as 501):
  - "…, parte di un progetto comune" has no numbers;
  - "Part Mix and Vol. CD and Book Dim and No. Mi" has none;
  - "parte di …" on both sides agrees, and with "parte" on one side only it agrees too;
  - "Part IV, Volume XXXIX, Book ix" gives 4, 39, 9;
  - "Part IV" / "Part VI" still do not agree.
- **Accepted:** "Volume XL" is NOT read as a number (`titleNumbers("Volume XL")` is []). The test pins this.

### M3: a test for the identifier lookup
- **New test** in `resolve-titles.test.ts`: "R766 (M3): an identifier from the text whose work is the next volume is a title conflict; the file keeps its own values".
  - The PDF has the embedded title "…, Volume 1" and "doi:10.5555/v2" in its text. The OpenAlex DOI lookup (MockAgent) answers "…, Volume 2".
  - Expected: `titleConflict` true, the title still "…, Volume 1", no DOI taken, needs-review, confidence below auto-accept.
- **Proved:** I reverted `resolve.ts:502` and `:508` to plain `titleSimilarity(...) >= 0.9`. The test failed with `expected false to be true`, on `titleConflict`: the pair had become a near match. I restored the file with `git checkout -- packages/library/src/import/resolve.ts`. No product code changed.

### M4: an export whose only entries are inside a @comment
- **Change:** `packages/library/src/import/refman.ts:462-463`. When an export has no readable reference, the unreadable reason is the reason followed by the parser's notes, joined by a space. Only the BibTeX parser gives such notes; RIS, CSL-JSON and Zotero RDF ignore the callback.
- **Where it is shown:** wherever an unreadable reason appears.
  - The dry run's `unreadable[].reason`. The screen `StepScan.tsx` shows it, but the interface is not mine.
  - The batch report's `failures[].reason`: report.json and report.md, and `StepReport.tsx`.
  - The command line: the dry run's `  <path>: <reason>` line, and the import's `  failed  <item>: <reason>`.

  In this case the note is no longer a separate `notes` line, so it is not said twice.
- **Tests,** each **seen failing first:**
  - `refman.test.ts` "R766 (M4)…": through the Bulk Import engine, the dry run's reason, the dry run's notes empty, and the batch report's failure reason. The singular form is checked in the dry run.
  - `apps/cli/src/cli.test.ts` "R766 (M4)…": the dry run's printed line, and the import's `failed` line.
- **New sentences a researcher sees,** word for word:
  - "The export file contains no references that could be read, so nothing was imported from it. N lines inside a @comment look like entries; they were not imported."
  - "The export file contains no references that could be read, so nothing was imported from it. 1 line inside a @comment looks like an entry; it was not imported."

### M5: accepted, not changed
See known limits.

### M6: not built (it is more than one call)
The export reader does not turn LaTeX into text at one point for all fields:
- `bibText` (`refman.ts:804`, `clean(latexToText(cap(v)))`) is applied field by field (`bibFields`, `:909`): title, container, publisher, the biblio fields and keywords.
- The DOI, ISBN, ISSN and URL are read raw.
- Names go through `bibName` (`:876`), which splits at " and " outside braces before decoding each part.

The sidecar applies one cleaning to every field (`sidecar.ts`, `clean(cap(value).replace(/[{}]/gu, ""))`), the DOI included. Putting `latexToText` there would decode the DOI and ISBN as well: "--" becomes a dash and "~" a space. These are not "the same fields".

Doing it rightly would need three things:
- a raw read for doi and isbn, and the decoded read for the other fields (two getters);
- names decoded per part after the split;
- an import of `latexToText` from `refman.ts` into `sidecar.ts`, which is a cycle, since `refman.ts` imports `sidecar.ts`. The function would better move to `bib-blocks.ts`.

No sidecar test changed.

### M7: accepted
Nothing added.

### Existing tests changed
- `resolve-titles.test.ts`, "an embedded title with another volume than the reference manager's is a conflict, not the same title": the `cut` sub-case went from conflict to "part" (agrees, not recorded), as R766 I1 rules.

No other existing assertion changed.

### Known limits
- **M5:** a quoted value with an unbalanced "{" (`title = "A { B",`) is not valid BibTeX. The one scanner reads it as the export reader does: the next field is swallowed, and the eof doubt is given. Separately, and as before this batch, a quoted value never closed and followed by "}" loses the fields after it with no doubt.
- **M1 a:** the split needs the full stop ("Vol.II"). A volume word glued with no full stop ("VolII", "No3" works through its digit) is not split, because "voli", "noi" and "nov" are words.
- **M2:** roman numerals from XL upwards after a volume word are not numbers ("Volume XL" against "Volume XLI" is decided by similarity alone), as R766 accepts.
- Similarity itself is unchanged. "٢٠١٩" and "2019" are different words to `titleSimilarity`, so a short title written both ways can fall below 0.9 on similarity alone.

### Runs (single files, `nice -n 10`, at 73fd7b0; load average about 12 on 4 cores)
- @ao/core `src/verify/verify.test.ts`: Tests 117 passed (117)
- @ao/core `src/import/import.test.ts`: Tests 30 passed (30)
- @ao/library `src/import/resolve-titles.test.ts`: Tests 35 passed (35)
- @ao/library `src/import/sidecar.test.ts`: Tests 19 passed (19)
- @ao/library `src/import/in-library.test.ts`: Tests 34 passed (34)
- @ao/library `src/import/bulk/bulk.test.ts`: Tests 103 passed (103)
- @ao/library `src/import/refman.test.ts`: Tests 4 failed | 144 passed (148).
  - The 4 failures are only the timing tests "linear parsing… < 1 s", at 1.1 to 2.2 s: BibTeX unterminated, BibTeX many entries, RIS many records, Zotero RDF many items.
  - Re-run alone (`-t "linear parsing"`), the same 4 fail at load average 12, and RIS and RDF are code I did not touch. The review saw the same failures on base 7a7125e.
  - The change in `refman.ts` runs only after parsing, so it is the machine, not the change. Every other test in the file passes, the new M4 test included.
- @ao/library-service `src/project-recheck.test.ts`: Tests 5 passed (5)
- @ao/cli `src/cli.test.ts`: Tests 43 passed (43)
- typecheck @ao/core, @ao/library, @ao/cli: clean

No permission check refused anything. One scratch file, `m2-block.txt`, was used in my own session scratchpad (not a shared folder) and removed by its exact name.
