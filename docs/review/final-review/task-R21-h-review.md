# Round 21, batch H — review (worktree `kg-7`, branch `r21-h-tests`, 7a7125e..577373b)

## Verdict: READY WITH FIXES

The batch's own changes hold. Every new or changed test passed three runs out of three at a load average of 13 to 21 on 4 cores. Each test I broke the code for failed. The two fixes below are to existing tests in `html-strip.test.ts`, a file this batch changed. Neither test was touched and both are uncertain by construction. Both failed here. The full verification will run them.

## Important (existing tests in a file this batch touched; not caused by the batch)

**I1. `packages/library/src/capture/html-strip.test.ts:221-234`: "the pre-scan is linear: 4 MB in well under a second" is a 700 ms wall-clock budget on a synchronous scan.**
- **Runs:** it failed in 2 of my 3 runs (1174 ms and 1546 ms on the first shape) and passed in 1.
- **Probe:** CPU time (`process.cpuUsage`) for the first shape, cold, was 300–430 ms, against a wall time of 457–806 ms. On a quiet machine it should pass, but with less than 2× margin. The first, cold shape is the tightest. In a full verification with four forks on four cores it is marginal.
- **What it protects:** that the pre-scan is linear, not quadratic. Speed itself is not what it guards. The time limit that cuts a slow strip in the product is `HTML_STRIP_TIMEOUT_MS` (10 s, in the worker).
- **Not touched by the batch:** `html-strip.mjs` is byte-identical to the base, and `browser-capture.ts` changed only in comments.
- **Smallest mend:** raise the bound to 5 000 ms, with a comment saying a quadratic scan of 4 MB takes minutes, so the bound still catches it. Alternative: a ratio, best of 3, CPU time: 4 MB vs 1 MB < 8 (quadratic gives 16). The library runs Vitest in forks, so `process.cpuUsage()` covers this file only.

**I2. `html-strip.test.ts:269-278`: "at most 8 snapshots wait for a worker" failed in 2 of my 3 runs. The implementer's report does not mention it.**
- **Runs:** 9 fulfilled, then 6, where 10 were expected.
- **Cause (probe):** under load, each 30 000-paragraph strip takes about 10.3 s and hits the product's 10 s budget. The rejected pages said "could not be processed in time".
- **Smallest mend:** set `bc.htmlStripTuning.timeoutMs = 120_000` in that test, restoring it in `finally` as the test at :257-261 already does. The queue limit under test does not depend on the time budget.

## Minor
- **M1, FR-725:** the report understates the side effect. A full-width number split after Latin letters now keeps a space: `"abc１\n２年"` was `"abc１２年"` and is now `"abc１ ２年"`. This matches plain digits (FR-725 (2)). Nothing else changes.
- **M2, FR-713 (`apps/browser-extension/src/find.test.ts:659-683`):** the test still rests on a real 1 s piece wait. The first piece's work must finish inside it: measured whole-test times of 1142, 1226 and 1225 ms at load 15–18 put that work at about 150–230 ms. A stall over about 1 s would fail its counts, not its limit. The GitHub overrun past 5 s was not explained. The batch did not add this. The mend, if wanted, is an injected clock for the piece wait.
- **M3, FR-631 (`FieldEvidencePopover.tsx:147-148`):** the comment says "a key still held sends repeated keydowns, which are never taken". That holds only where the platform marks the repeat. A key held across a blur, on a platform that does not mark repeats, is taken as a fresh press after the blur. That is the platform the `pressed` check exists for. It is narrow: the key must be held through a window blur. Mend: say so in the comment.
- **M4, FR-712 (`apps/desktop/e2e/lifetime.test.ts:96-128`):** the tests count the waits but never assert the 200 ms. Mend: `expect(waits).toEqual([200])`.

## The new and changed tests (each file run 3× alone, `nice -n 10`, load 13–21)
| Test | Certain? | Runs |
|---|---|---|
| VerificationBadge: FR-631, second keydown not taken | certain (fireEvent return values; no timer) | 3/3 pass |
| VerificationBadge: FR-631, key-up prevented | certain | 3/3 |
| VerificationBadge: FR-631, key-up lost to a blur, next Enter honoured | certain (positive `waitFor`) | 3/3 |
| VerificationBadge: FR-631, held at open, then blur | certain | 3/3 |
| job-journal-paths: FR-688, link planted during the job | certain: the link is made before the stub answers "done". It uses the existing 5 ms poll seam, and the outcome is positive | 3/3 |
| lifetime: FR-712, five scripted-reader cases | certain (no real wait, no /proc) | 3/3 |
| find: FR-713, stalled file (limit 30 s, this test only) | as before: a real 1 s piece wait (M2) | 3/3 (1142, 1226, 1225 ms) |
| PdfPages: FR-747, same-step canvas release | certain: `act` is synchronous, and the count is taken in the replacement's own layout effect | 3/3 |
| geometry: FR-725, three new cases | certain (pure) | 3/3 (27/27) |
| html-strip: FR-740, 512 MB child process | certain in my runs: 2.9, 6.3, 7.7 and 10.2 s; limits 90 s in the child and 150 s for the test | 3/3 pass (plus 1 more alone) |

In the same three runs of `html-strip.test.ts`, I1 failed 2/3 and I2 failed 2/3. Both tests are untouched by the batch.

Also run once, all passing:
- `Reader.test.tsx` 59/59
- `routes/reader.test.tsx` 13/13
- `ReaderHandover` 3/3
- `Reader.highlights` 31/31

Typechecks exited 0 for `@ao/ui`, `@ao/library`, `@ao/desktop` and `@ao/browser-extension`. The report did not typecheck the extension.

## FR-725 line-join, before (7a7125e) → now (probe through `normaliseQuote` / `joinQuotes`)
| Input | Before | Now |
|---|---|---|
| `研究した。１\n２０２０年には` (full-width note mark) | `研究した。１２０２０年には` | `研究した。１ ２０２０年には` |
| `研究した。１\n2020年` | `…１2020年` | `…１ 2020年` |
| `研究した。1\n2020年` (plain) | `…1 2020年` | same |
| joinQuotes `["研究した。１","２０２０年には"]` | joined | `…１ ２０２０年には` |
| `the self-　\nevident` | `the self-　evident` | `the selfevident` |
| `研究-　\n方法` | `研究-　方法` | `研究方法` (as `研究-\n方法` already was) |
| `研究　\nmethod` (full-width space, no hyphen) | `研究　method` | same |
| `「研究」1\n2020年` (note after closing bracket) | `「研究」12020年` | same (left, ruled accepted) |
| `『白書』20\n23年版` (split year) | `『白書』2023年版` | same |
| `西暦20\n23年`, `西暦２０\n２３年` | joined | same |
| `it was studied.\nThe next`, `in 2020\n2021 was`, `self-\nevident` | `… The next`, `2020 2021`, `selfevident` | same |
| `２０２３\n２０２４` (no Chinese or Japanese text either side) | `２０２３２０２４` | `２０２３ ２０２４` |
| `abc１\n２年` | `abc１２年` | `abc１ ２年` (M1) |
| `研究\nmethod`, `method\n研究`, `２０２４\n年に`, Korean | unchanged | unchanged |

- **Existing cases:** the `geometry.test.ts` diff is additions only, and all 27 tests pass.
- **Stored quotes:** nothing stored is compared by its joined text. `quoteStillMatches` (`textCheck.ts:148-164`) folds both sides with NFKC and strips every non-letter and non-digit, so a space or hyphen difference cannot flag a stored highlight. Highlights are found by their rectangles.

## FR-747, read
- **Cost:** the clean-up is `releaseAll()` over `slots`, of which there are at most `MAX_RENDERED_PAGES` (6) whatever the PDF's length, plus the static `TextLayer.cleanup()`. That is cheap and does not grow for a 500-page PDF.
- **Precedent:** `Reader.tsx:404-413` already ends the document in a layout-effect clean-up for the same reason (A9).
- **Order:** on deletion, React runs the parent's layout clean-ups first, so the handle is destroyed before `releaseAll`, as it was before (passive order); the calls are guarded with `quietly`. `mounted` is still false during the layout effects at :254 and :259 on the first mount, because they are declared earlier.
- **StrictMode:** `main.tsx` uses it. Its mount / clean-up / mount does nothing on the first clean-up, because nothing is drawn yet.
- **Switching sources:** `PdfPages` is not keyed by handle, so it stays mounted and its clean-up does not run. That is unchanged.

## FR-631 / FR-712 / FR-740, read
- **FR-631:** the listener is on `window`, it is non-capture (an element's blur does not reach it), and it is removed in the effect's clean-up.
- **FR-631, a key-up after the blur:** it is now prevented, so a Space held across a blur does not click. That errs toward swallowing, never doubling. Escape is not in `acts`, so the change does not affect it.
- **FR-712:** the second look hides nothing the old check found. A process whose environment cannot be read was never checked for its HOME. Writes outside the run's folder are checked elsewhere (`homeChanges`).
- **FR-740's notes are true** (probe, Node 22.23.4, `NODE_OPTIONS` cleared): a worker with `maxOldGenerationSizeMb: 256` gets 304 MB, against 560 MB with `--max-old-space-size=512` and 2096 MB with 2048. `service.rs:116` passes 512.
  - This shell's `NODE_OPTIONS` carries `--max-old-space-size=8192`, so the test's stripping of that option is needed and works.
  - The child peaked at about 640 MB RSS; about 11 GB was free.

## Mutations
| Mutation | Result |
|---|---|
| `PdfPages.tsx:382` back to `useEffect` | FR-747 test fails ("expected 1 to be 0"), deterministic |
| `worker-client.ts:577` pre-publish check removed | FR-688 test fails (no WorkerJobError: it published through the link) |
| `lifetime.ts` second look removed | 4 of the 5 FR-712 tests fail |
| `FieldEvidencePopover.tsx` blur listener on `document` instead of `window` | both FR-631 blur tests fail |
| FR-740 test limit set to 3 s (a forced timeout) | times out; `ps` afterwards shows no child left; the temporary folder is removed |

Every file was restored. `git status --short` is empty, and the probes (`zzr21h*`) were removed by name.

## What I could not check
- A real Mac or WebKit, for autorepeat marking after a window blur (M3).
- GitHub's runner, for what made FR-713's test pass 5 s.
- A quiet machine, for I1: my estimate comes from CPU time.
- A full-suite run (not allowed).
