# Round 21, batch C: review (FR-624, FR-627, FR-695, FR-628, FR-629)

Worktree `.claude/worktrees/kg-3a`, branch `r21-c-parsers`, range 7a7125e..839f8ef. Reviewed against the coordinator's rulings: the part rules stay, "2nd edition" against "Second Edition" is accepted, and the rule stays in `checkIdentifier`.

## Verdict: READY WITH FIXES
There is one Important finding. It needs a decision from the coordinator, because the fix touches a test the brief asked for. There are seven Minors.

## Important

**I1. FR-695: whether a title missing its year or volume agrees now depends on the title's length, and the more similar pair is the one that conflicts.** `packages/library/src/import/resolve.ts:152` turns every pair at or above 0.9 whose numbers differ into "other" (a conflict) before the part rules (R410) are tried. The same pair below 0.9 still reaches the part rules: the title without its subtitle, or a run of real words. That pair agrees and is not recorded. I checked this through `resolveItem` with a probe: a Zotero record plus a PDF whose embedded title leaves out the number, no lookups.

| Zotero title | Embedded title | sim | Result |
|---|---|---|---|
| The Making of the Modern Commonwealth: 1945–1965 | The Making of the Modern Commonwealth | 0.909 | title **conflict**, needs-review, 0.6 |
| The Making of the Commonwealth: 1945–1965 | The Making of the Commonwealth | 0.889 | single-source, ok, 0.9 |
| World Development Report 2019: The Changing Nature of Work | World Development Report: The Changing Nature of Work | 0.941 | **conflict**, needs-review, 0.6 |
| World Development Report 2019 | World Development Report | 0.857 | single-source, ok, 0.9 |
| Annual Report on Migration and International Protection Statistics 2018 | (same, no year) | 0.941 | **conflict**, needs-review, 0.6 |

Before this change, all five were ok.

- **Downstream:** with one extra number token, similarity is at or above 0.9 whenever the base title has five or more distinct words (2N/(2N+1)). Take a bulk import of a yearly report series (a few thousand items) whose PDFs carry the generic report title as metadata, a very common case. It now sends one needs-review item per report with a title of five words or more. Before, it sent none. Shorter titles still pass. No item is silently replaced and nothing crashes: the Zotero values stay, and the embedded title is recorded as conflicting evidence.
- **Why it is wrong:** the coordinator's ruling (1) leaves the part rules as they are. This line overrides them only for the closer pairs. It also breaks a pair the dispatch says must still agree: "the same title with and without a subtitle that carries a year".
- **Smallest fix:** on line 152, return "other" only when the part rules do not hold. That is: `if (titleSimilarity(...) >= TITLE_AGREE && !(withoutSubtitle(embedded, reference) || runOfRealWords(embedded, reference) || withoutSubtitle(reference, embedded))) return "other";`. Or delete line 152, which comes to the same thing.
- **Cost of the fix:** the `cut` sub-case of the library FR-695 test (`resolve-titles.test.ts`, "…Volume 1" against the bare title) then becomes "part". The same shorter pair is already "part" today.
- **The other way:** keep line 152 as it is and accept the length dependence, deciding knowingly.

## Minor

**M1. FR-695 misses some ways of writing a number** (`packages/core/src/verify/evidence.ts:100-112`, probe):
- "…, Vol.II" against "…, Vol.III" (no space) still agree. After normalisation the words are `volii` and `voliii`: there is no digit and no volume word before them.
- Arabic-Indic and Devanagari digits are not numbers. In JavaScript, `\d` with the `u` flag is ASCII only, and NFKD does not fold these digits. So "تقرير … ٢٠١٩" against "… ٢٠٢٠" agree (sim 0.917). The same year written in Arabic-Indic and in ASCII digits disagrees.
- Full-width digits (２０１９) and "²" are folded and work.
- Fix:
  - match `/\p{Nd}+/gu` and map each digit to its value;
  - split a leading `vol`, `no` or `pt` off a word ("volii" gives "ii") before the roman and spelled-out check.

**M2. A roman numeral is read from an ordinary word after a volume word.** Italian "parte di" reads as 501. "mi", "mix", "dim" and "cd" after a volume word read the same way. When both sides have the phrase, no harm is done. When one side words it differently, the titles disagree wrongly. Fix: accept a roman numeral only up to a small bound (for example 50), or only when it is a numeral in the original text (upper case, or a single letter).

**M3. The identifier-lookup change has no test.** `resolve.ts:503,509` is the near-match or accepted outcome against a conflict. I reverted both lines to plain similarity, and all 27 tests in `resolve-titles.test.ts` still passed (restored). Fix: one test in which an identifier from the text resolves to "…Volume 2" for a file titled "…Volume 1", expecting a title conflict that keeps the file's own values.

**M4. FR-624: an export whose only entries are inside a `@comment` gets no explanation.**
- What the person sees: one line, "The export file contains no references that could be read, so nothing was imported from it." Nothing more.
- Proof: the parser emits "1 line inside a @comment looks like an entry; it was not imported." (probe). But `exportAdapter` throws `REFMAN_REASONS.empty` before it passes on the notes (`refman.ts:462-464`).
- The one sentence that explains the loss is dropped in exactly the case where it would help most. This follows the brief's "where the report's other lines appear", so it is not a defect against the brief.
- Fix: when `records` is empty and `parseNotes` is not, append the note to the unreadable reason.

**M5. FR-627: a quoted value with an unbalanced "{" now swallows the next field.**
- Input: `title = "A { B",` followed by `doi = {…}`.
- Before: title "A B", DOI read, the eof doubt given.
- Now: title `A B", doi = 10.5555/x`, DOI lost, the same doubt given.
- This is the export reader's behaviour, as the one-scanner rule requires. Not silent, but the shown title is garbage.
- Also unchanged and pre-existing: a quoted value that is never closed, followed by `}`, loses the DOI with **no** doubt. The brief's "still raises the doubt it raised" holds only for braced values.

**M6. FR-627: sidecar titles show LaTeX escapes.** `\}` now reads "Sets \ and Braces", and `\"` reads `Saying \"No\" Twice`. Before, the title was cut off ("Sets \", "Saying \"). This is the same class as the existing `{\"u}`, which gives `M\"uller`. The report's claim that `{\"o}` gives `"o` is wrong: the backslash stays. It is not a new kind of garbage, but more titles now carry it. Fix, outside this item: run the sidecar values through the export reader's `latexToText`.

**M7. FR-695: new conflicts on the safe side, beyond "2nd/Second edition"** (by the rule, listed for the record):
- "…in the 21st Century" against "…Twenty-First Century";
- "First Edition" against "1st edition";
- a DOI, page range or "Chapter 3:" that leaked into an embedded title, or "2nd ed." on one side only.

Each is now a conflict, sent to review, where before it agreed. Separately, `recheck.ts:66` calls `agree()`, so items already in a library may change to conflict when they are next checked again. I could not check when a recheck runs.

## FR-695 table (probe of `titleSimilarity` and `titlesAgree`; base title of 12 words)

| Pair | sim | Before | After | Right? |
|---|---|---|---|---|
| Vol.II / Vol.III | 0.917 | agree | **agree** | wrong (M1) |
| Vol. 2 / Vol. II | 0.923 | agree | agree | right |
| Volume 2 / Volume two | 0.923 | agree | agree | right |
| Volume ² / Volume 3 | 0.923 | agree | differ | right |
| Vol.2 / Vol.3 | 0.917 | agree | differ | right |
| No. 3 / № 4 | 0.923 | agree | differ | right |
| No 3 / № 3 | 1.0 | agree | agree | right |
| Part 1 / Part I | 0.923 | agree | agree | right |
| (1990) / (1991) | 0.917 | agree | differ | right |
| 1990–2000 / 1990-2000 | 1.0 | agree | agree | right |
| 1990-2000 / 1990 - 2000 | 0.880 | differ | differ | unchanged (similarity already) |
| Arabic-Indic ٢٠١٩ / ٢٠٢٠ | 0.917 | agree | **agree** | wrong (M1) |
| Arabic-Indic ٢٠١٩ / ASCII 2019 | 0.917 | agree | **differ** | wrong (M1) |
| full-width ２０１９ / 2019 | 1.0 | agree | agree | right |
| Devanagari २०१९ / २०२० | 0.917 | agree | **agree** | wrong (M1) |
| COVID-19 / COVID‑19 (U+2011) | 1.0 | agree | agree | right |
| G20 / G7 | 0.917 | agree | differ | right |
| First Edition / 1st edition | 0.923 | agree | differ | safe side (M7) |
| Band XII / Band XIII | 0.923 | agree | differ | right |
| Second Volume / Third Volume; Tome Ier / IIe | 0.923 | agree | agree | outside the rule as written |
| Twenty-First / Twenty-Second Century | 0.923 | agree | agree | outside the rule, like Northern/Southern |
| parte di … / parte II di … | 0.968 | agree | differ (501 against 2) | right outcome, wrong reading (M2) |
| Title: 1945–1965 / Title | 0.957 | agree | differ | through import: **I1** |
| Title: A Study of 2019 / Title | 0.880 | differ | differ | unchanged |
| Chapter 3: Title / Title | 0.917 | agree | differ | by rule; safe side (M7) |
| Title doi:10.1234/abcd / Title | 0.957 | agree | differ | by rule; safe side (M7) |
| Title pp. 123-145 / Title | 0.917 | agree | differ | by rule; safe side (M7) |
| Title, 2nd ed. / Title | 0.917 | agree | differ | by rule; safe side (M7) |
| Web 2.0 / Web 2 0 | 0.889 | differ | differ | unchanged |
| 10,000 / 10000 | 1.0 | agree | agree | right |
| 10,000 / 10 000 | 0.889 | differ | differ | unchanged |
| 21st Century / Twenty-First Century | 0.923 | agree | differ | safe side (M7) |
| 1990s / 1990’s | 1.0 | agree | agree | right |

**Callers.** `titlesAgree` is used at every place the report names:
- `checks.ts:173`, through `similarEnough`;
- `checks.ts:221`;
- `checks.ts:355`;
- `resolve.ts:150`, `:503`, `:509`, `:606` and `:621`.

Each turns "numbers differ" into the outcome that a pair below the threshold gets:
- core: conflict, or unverified for the DOI;
- import: the title-conflict branch; the title search is not taken.

None replaces a title silently, and none can throw: the function is pure string work. The part path cannot let a pair at or above 0.9 with differing numbers agree, because line 152 returns first (see I1 for the cost). `dedupe.ts` (0.92), `find/search.ts` and `find/reference.ts` keep plain similarity, as the report says.

## FR-624 checks (probe of `parseBibtexEntries`)
- These are each counted: `@Comment{` and `@COMMENT{` with `@Article{`; CRLF line endings (each line counted once); `@comment(`; a type word followed by spaces or a tab before the brace.
- A comment that closes properly and holds entries on purpose is counted too ("2 lines…"). That is right by the brief: the two cannot be told apart.
- These are not counted, as the brief says ("at the start of a line"): an `@article{` in the middle of a line, and `@comment{@article{…` on the same line.
- Both sentences match the brief word for word.
- The line reaches the dry run's `notes` and the batch report's `notes` (bulk test), the command line (`apps/cli/src/commands/import.ts:116,194` prints both), and the screens (`StepScan.tsx:120`, `StepReport.tsx:266`).

## Mutations (each restored with `git checkout -- <file>`)
| Mutation | Result |
|---|---|
| FR-628: strip of `#library=N` removed (`run.ts:194`) | `in-library.test.ts`: FR-628 test fails (1 failed, 33 passed) |
| FR-629: `onFolderPath` check removed (`run.ts:244`) | FR-629 test fails, `expected [] to deeply equal [Array(1)]` |
| FR-695: core `similarEnough` back to plain similarity | `verify.test.ts`: corroboration test fails, unverified instead of conflict |
| FR-695: `resolve.ts:152` disabled | `resolve-titles.test.ts`: the embedded-volume test fails, single-source instead of conflict |
| FR-695: `resolve.ts:503,509` back to plain similarity | **all 27 pass** (M3) |
| FR-624: count never incremented | 3 FR-624 tests fail (plus 2 timing tests, see below) |

## Runs (single files, `nice -n 10`, at head after restoring)
- @ao/library:
  - `sidecar.test.ts`: 19/19
  - `resolve-titles.test.ts`: 27/27
  - `export/refman-export.test.ts`: 21/21
  - `attach.test.ts`: 69/69
  - `in-library.test.ts`: 34/34
  - `refman.test.ts`: 145/147. The two failures are the timing tests "linear parsing… < 1 s": BibTeX unterminated entries, and Zotero RDF many items, at 1.2 to 1.7 s. I ran the base `refman.ts` (7a7125e) under the same load (load average 13 on 4 cores) and the same two fail, so the cause is the machine, not this change.
- @ao/core: `verify.test.ts` 114/114.
- Typecheck of @ao/core and of @ao/library: clean.
- `git status --short` is empty, and every probe has been removed.

## Not checked
- The full test suite. I did not run `bulk.test.ts`, `bulk-abandon.test.ts` or core's `import.test.ts`.
- The two timing tests on an idle machine.
- When a stored item is checked again (`recheck.ts`), which decides when existing libraries see the M7 and I1 conflicts.
- Real exports from JabRef or BibDesk.
- The import screens showing the new line, which needs a real Mac.

No permission check refused anything.

---

# Second look (fix round 839f8ef..73fd7b0, Ruling R766)

## Verdict: READY
I found no Critical or Important issue. There are two Minors.

## Checks

### 1. I1: the probe through `resolveItem` (Zotero record against an embedded PDF title, no lookups), at 73fd7b0
| Reference | Embedded | 839f8ef | 73fd7b0 |
|---|---|---|---|
| The Making of the Modern Commonwealth: 1945–1965 | …without the dates | conflict, 0.6 | single-source, ok, 0.9, not recorded |
| The Making of the Commonwealth: 1945–1965 | …without the dates | ok | ok |
| Annual Report on Migration … Statistics 2018 | …without the year | conflict | ok, not recorded |
| World Development Report 2019 | World Development Report | ok | ok |
| World Development Report 2019: The Changing Nature of Work | …Report: The Changing… | conflict | conflict |
| B, Volume 1 | B, Volume 2 | conflict | conflict |
| B, Report 2019 | B, Report 2020 | conflict | conflict |
| B: Volume 2 / B (either side) | | – | ok (part) |
| B, Vol.II | B, Vol.III | agree before M1 | conflict |
| B 2019 | B ٢٠١٩ | – | ok |
| Census of Population 2011: Volume 1 | Census of Population 2021 | – | conflict |

- **Every row follows R766.** Row 5 stays a conflict because the year sits inside the title, so no part way holds.
- **Is there a pair at or above 0.9, numbers different, that agrees though neither title is a part of the other?** Not possible, by construction (`resolve.ts:148-153`): every part way needs the shorter title to be a prefix or a contiguous run of the longer one's words. So the shorter title's numbers are always a contiguous part of the longer one's, and a different number in the shared words can never pass.
- **"…Volume 1" against "…Volume 2" still conflicts:**
  - in core's check (`verify.test.ts`, 117/117);
  - in `resolve.ts`, through the probe above;
  - in the identifier lookup (the M3 test).
- Core's check has no part ways of its own. That is unchanged: an embedded "part" title is simply not recorded.

### 2. M1 and M2 (probe of `titleNumbers` and `titlesAgree`)
- **These now conflict:**
  - "Vol.II" / "Vol.III", "No.3" / "No.4", "pt.1" / "pt.2", "Part IV" / "Part VI", "Edition.I" / "Edition.V";
  - "٢٠١٩" / "٢٠٢٠", and Thai "๒๕๖๒" / "๒๕๖๓".
- **These agree:**
  - "٢٠١٩" / "2019", Bengali "১৯৯০" / "1990", mathematical bold "𝟐𝟎𝟏𝟗" / "2019";
  - "Vol. 2" / "Volume 2".
- **These are words, not numbers:** "parte di" and "Volume XL" / "XLI". "Volume XL" is accepted as a known limit.
- **No new false number from the glued split:**
  - The split needs a full stop between the volume word and the next word, and a non-letter before the volume word. So "volume", "notes", "north" and words containing "pt" are untouched.
  - "Notes.IV" is no number.
  - "www.no.x" gives none, because the full stop before "no" is removed by normalisation.
  - "No. I Will Not Go" reads 1 on both sides, as it did before this round, so the pair still agrees.
- **No false conflict in scripts whose digits now count:** a digit counts only by its value, and Han, kana and Thai number words are not `\p{Nd}`.
- One run of 200,000 digits takes 430 ms in `titleNumbers`. That is irrelevant for real titles (see m2).

### 3. M3 and M4
- **M3:** I reverted `resolve.ts:502,508` to plain similarity, and the M3 test failed ("R766 (M3): an identifier from the text whose work is the next volume…"). Restored.
- **M4:** an export whose only entries are inside a `@comment` now gets this reason, and the notes list stays empty, so the line is not said twice:
  - plural: "The export file contains no references that could be read, so nothing was imported from it. 2 lines inside a @comment look like entries; they were not imported."
  - singular: "…nothing was imported from it. 1 line inside a @comment looks like an entry; it was not imported."

  It reaches the dry run's `unreadable[].reason`, the batch report's `failures[].reason` (`refman.test.ts`), and the command line's dry-run line and `failed` line (`cli.test.ts`). Both sentences match the ruling word for word. `REFMAN_REASONS.empty` is compared nowhere else in product code (grep).

### 4. M6 not built: the judgement is right
The export reader decodes LaTeX field by field:
- `bibText` at `refman.ts:804`, applied by `bibFields`;
- names through `bibName` (`:877`), split at " and " before decoding.

The DOI and ISBN are read raw. The sidecar cleans every field at one point, the DOI included (`sidecar.ts`). `latexToText` there would rewrite "~" and "--" in DOIs and URLs. Calling it would also need `sidecar.ts` to import from `refman.ts`, which already imports `sidecar.ts` (`refman.ts:37`): an import cycle. So it is not one call on the same fields.

### 5. Tests loosened or deleted
The only removed assertion is the `cut` conflict in `resolve-titles.test.ts`. It was replaced by `expectAgrees` plus "not recorded", as R766 rules and as the report names. No other existing assertion changed.

## Mutations (each restored; `git status --short` empty)
| Mutation | Result |
|---|---|
| I1: put back `if (titleSimilarity ≥ 0.9) return "other"` before the part ways | `resolve-titles.test.ts`: 3 fail (the `cut` case, Modern Commonwealth, Annual Report) |
| M3: `resolve.ts:502,508` back to plain similarity | the M3 test fails |
| M2: the old roman pattern (up to MMMCMXCIX) | `verify.test.ts`: "R766 (M2)…" fails |
| M1 a: the glued split removed | `verify.test.ts`: "R766 (M1 a)…" fails |

## Minor
- **m1.** `packages/core/src/verify/evidence.ts:88-92` `digitValue` steps back through the digit run, testing a regex at each step: up to 50 tests per digit for the mathematical digits, which form five consecutive runs. It is correct (modulo 10), only slow on pathological input. A table or `Number.parseInt` would do no better across scripts. Leave as is, or cap the title length that is read.
- **m2.** The known limits are right as stated: "Volume XL", "VolII" with no full stop, and "٢٠١٩" against "2019" still differing in similarity. Nothing to add.

## The four timing tests ("adversarial inputs: linear parsing (1 MB each, < 1 s)", `refman.test.ts:777-850`)
Each times a whole adapter `scan` of 1 MB: parse plus one ScanItem per record. At load average 15, measured alone:

| Test | Input | Measured | What it guards |
|---|---|---|---|
| BibTeX: unterminated entries on lines | about 105k `@a{k, t={` lines | 1.7 s | each entry is cut at the next entry line, not read to the end of file (R362 g, R366) |
| BibTeX: many entries | about 52k `@misc{…}` | 1.2 s | per-entry cost stays constant |
| RIS: many records | about 42k records | 0.8 to 1.1 s | per-record cost stays constant |
| Zotero RDF: many items | about 17k `bib:Book` | 1.1 s | per-item cost stays constant |

**Would 5 s still protect them?**
- **Yes for the faults they are named for.** A fault that is quadratic in bytes (an entry read to the end of the file, a rescan from the start) costs 10^10 or more steps: tens of seconds to minutes, far above 5 s.
- **Weaker for a fault quadratic in records with a cheap step** (an array search per record): 0.5 to 5 × 10^9 steps, about 1 to 10 s. It could pass under 5 s.
- **Suggestion:** if that matters, also assert that twice the input takes less than 3 times as long. Under load, though, that ratio is uncertain too.

## Runs at 73fd7b0 (single files, `nice -n 10`, load average 13 to 15)
- @ao/core `verify.test.ts`: 117/117
- @ao/library `resolve-titles.test.ts`: 35/35
- @ao/cli `cli.test.ts`: 43/43
- @ao/library `refman.test.ts`: 144/148. The 4 failures are exactly the four timing tests, at 1.5 to 2.2 s in the full file and 0.8 to 1.7 s when run alone. Every other test passes, the new M4 test included.
- Typecheck of @ao/core and of @ao/library: clean.
- `git status --short` is empty, and every probe has been removed by its exact name.

## Not checked
- The two screens (`StepScan`, `StepReport`) showing the joined reason; that needs a real Mac.
- In this round I did not re-run `bulk.test.ts`, `sidecar.test.ts`, `in-library.test.ts`, core's `import.test.ts` or the recheck tests. The implementer reports them passing.
- The timing tests on an idle machine.

No permission check refused anything.
