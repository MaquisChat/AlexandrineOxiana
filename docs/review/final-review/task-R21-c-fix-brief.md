# Round 21, batch C — fix round (Ruling R766)

You are a FRESH implementer taking over batch C after its review. The branch `r21-c-parsers` (worktree `/home/user/AlexandrineOxiana/.claude/worktrees/kg-3a`, head 839f8ef) already holds the batch as built: FR-627, FR-624, FR-695 and the tests FR-628, FR-629. You mend what the review found; you rebuild nothing.

## Read first, in this order
1. The common brief: `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/r21-common.md` (it binds you: tests first and seen failing, single test files at `nice -n 10`, the trailers, nothing under `docs/`, the rule on refused commands).
2. The batch's brief: `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R21-c-brief.md`.
3. The first implementer's report: `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R21-c-report.md`.
4. **The review, in full:** `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R21-c-review.md`. Its findings are named I1 and M1–M7; the rulings below use those names.
5. The diff so far: `git diff 7a7125e..839f8ef` in your worktree.

## The coordinator's rulings on the review
**I1 — mend as the reviewer says.** A difference in numbers makes a conflict ONLY when the "part" ways of agreeing (R410: the title without its subtitle, a run of real words) do not hold. So a title that merely leaves out a trailing year or volume and is a part of the other agrees, as it did before this batch; "…Volume 1" against "…Volume 2" and "Report 2019" against "Report 2020" still conflict. The test's `cut` sub-case becomes "part" (name the change in your report). Add the reviewer's five-row table as a test (the rows that must agree, and the row that stays a conflict: say which and why), and one more: two titles at or above 0.9 whose numbers differ and where NEITHER is a part of the other still conflict.

**M1 — mend both.** (a) A volume word written without a space before its numeral ("Vol.II" / "Vol.III", "No.3" / "No.4", "pt.1" / "pt.2") is split so that the numeral counts. (b) Digits of every script count as numbers by their VALUE (`\p{Nd}`): "٢٠١٩" equals "2019" and differs from "٢٠٢٠". Tests for each, both directions (differ → conflict; same value in two scripts → agree).

**M2 — mend.** After a volume word, a roman numeral is accepted only when it is a well-formed numeral from I to XXXIX (the letters i, v, x only). "parte di", "part mix", "vol. cd" are words, not numbers. Tests: "Parte di …" both sides and one side; "Part IV" / "Part VI" still conflict; "Volume XL" is NOT read as a number (say so in the report: accepted).

**M3 — add the test** the reviewer describes for the identifier-lookup change (an identifier from the text resolving to "…Volume 2" for a file titled "…Volume 1": a title conflict that keeps the file's own values). Prove it by reverting the two lines and seeing it fail, then restore. If a permission check refuses a command for that, do not try it another way: say so and show it by reading.

**M4 — mend.** When an export has NO readable reference and the parser made the `@comment` note, the unreadable reason is followed by that note: "The export file contains no references that could be read, so nothing was imported from it. N lines inside a @comment look like entries; they were not imported." (singular form as built). Find every place that reason is shown (the bulk import's report, the dry run, the command line) and test one of each kind that exists.

**M5 — accepted, not changed** (a quoted value with an unbalanced "{" is not valid BibTeX; the one scanner reads it as the export reader does, and the doubt is given). Say it under "known limits" in your report.

**M6 — mend ONLY IF it is one call.** The sidecar's values show LaTeX escapes (`M\"uller`, `Sets \ and Braces`). If the export reader turns LaTeX into text with one function at one point (`latexToText` or its like) and the sidecar reader can call the same function on the same fields without any other change, do that, and change (and NAME) the existing sidecar tests that pinned the raw escapes. If it needs more than that one call, build nothing and say what it would need.

**M7 — accepted** (new conflicts on the safe side). Add nothing.

## Not yours
The bulk import's behaviour and the Zotero web import (batch D), the participant names (batch E), the interface, `packages/core`'s likely-duplicates threshold (`dedupe.ts`) and Find's own title comparisons.

## Runs and report
Run alone every test file of the code you touch and the files that import it (`resolve-titles.test.ts`, core's `verify.test.ts` and `import.test.ts`, `refman.test.ts`, `sidecar.test.ts`, `in-library.test.ts`, `bulk.test.ts`, the recheck's tests), and the typechecks of `@ao/core` and `@ao/library`. One commit per finding mended. Append a section "Fix round (R766)" to `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R21-c-report.md`: per finding what changed with file:line, each test and that it failed first, every sentence a researcher sees that is new or changed (word for word), existing tests changed and why, known limits, the runs.
Final message to the coordinator, at most 150 words, exactly one: status, head commit, tests added, anything refused or left, the runs in one line.
