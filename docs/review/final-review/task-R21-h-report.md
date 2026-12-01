# Round 21, batch H — report (branch `r21-h-tests`, worktree `kg-7`, base 7a7125e)

Seven commits, one per item:

| Item | Commit | Kind |
|---|---|---|
| FR-631 | 5796e52 | fix (ui) + tests |
| FR-688 | c38d85b | test + comment order (library) |
| FR-712 | 6e6cee8 | fix (desktop e2e helper) + tests |
| FR-713 | 66c8785 | test limit only (extension) |
| FR-747 | 9bcef25 | fix (ui reader) + test |
| FR-725 remainder | 7756c8c | fix (ui reader) + tests; one case left (see below) |
| FR-740 remainder | 577373b | notes corrected + test (library) |

No sentence that a researcher sees is new or changed. No existing test was changed, loosened, skipped or deleted.

## FR-631 — the field-evidence dialog's key handling
**Found:** `packages/ui/src/components/FieldEvidencePopover.tsx:131-146` (before the change): the `pressed` check on keydown and the key-up prevention had no test; a key-up lost to a window blur left the key in `pressed` (or in `held`, for a key held when the dialog opened), so the next honest Enter was swallowed.
**Built:** `FieldEvidencePopover.tsx:147-156`: a `blur` listener on `window` (added in a `useEffect`, removed on unmount) clears both `pressed` and `held`. A key that is in fact still down sends repeated keydowns marked `repeat`, which stay refused. I cleared `held` as well as `pressed` (the brief names `pressed`): the same fault applies to a key held when the dialog opened, and the fix is the same.
**Tests** (`packages/ui/src/components/VerificationBadge.test.tsx`, in "R371 a"):
- "FR-631: a second keydown of a key pressed inside the dialog and not yet released is not taken …": proved by removing `|| pressed.current.has(e.key)`; it failed, then I restored the file.
- "FR-631: the key-up of Enter or Space whose press the dialog never took is prevented …": proved by removing the key-up `preventDefault` line; it failed, then I restored the file.
- "FR-631: a key-up lost to the window losing focus does not swallow the next honest Enter": failed first (onConfirm never called), passes now.
- "FR-631: a key held when the dialog opened, its key-up lost to the window losing focus, …": this renders `FieldEvidencePopover` directly with `heldAtOpen={["Enter"]}`. Without a blur the keydown is refused; after a blur it is taken; a `repeat` keydown is still refused. It failed first and passes now.

## FR-688 — the check just before publishing
**Built:** a test in `packages/library/src/job-journal-paths.test.ts`, "R400 (b), FR-688: the check made again just before publishing". It uses the neighbouring R400 (b) seam (`stubWorker`, `clientOf`). While the job runs, the stub worker replaces the folder the output is published into (`.tmp/worker-proxy-planted`) with a link to a folder outside the library. The job must fail with `WorkerJobError` `INPUT_NOT_FOUND`, with no path in its message, and nothing may be written outside. **Proved:** with the check at `worker-client.ts:577` removed, the job succeeded (it published through the link), so the test failed. Restored.
**Comments:** `packages/library/src/worker-client.ts` ≈:895-920. The doc comment "Moves (or encrypts)…" and the R400 (b) comment both stood above `pathless`. Each now stands above its own function (`outputInWork`, `publish`). No behaviour changed.

## FR-712 — the desktop scenario's process-environment check
**Found:** `apps/desktop/e2e/lifetime.ts` `processEnvProblems` reported "its environment cannot be read" at the first unreadable read of a process that was still running.
**Built:** `lifetime.ts:146-179`:
- an exported `ProcessReaders` (`environ`, `state` = the /proc stat state letter or null when gone, `wait`), passed as an optional third argument. The default readers use /proc and a synchronous `Atomics.wait` pause of 200 ms.
- When the environment is unreadable and the process still runs, the function waits once and looks again. A process that is gone or a zombie by then is no problem. One that has become readable is checked normally. One that still runs and still cannot be read is reported.
- The signature is compatible: the caller `desktop.e2e.ts:221` is unchanged and still synchronous.
**Tests** (`apps/desktop/e2e/lifetime.test.ts`, "processEnvProblems: a process caught in the act of ending (FR-712)"; scripted readers, no real sleep): gone a moment later; a zombie a moment later; readable a moment later (good and bad env); still running and still unreadable (reported); readable at once or already gone (no second look). All five failed first and pass now. The existing Linux test with real processes still passes.

## FR-713 — the extension's stalled-file test
**Timed alone here (3 runs):** 1204 ms, 1197 ms, 1254 ms, at a load average of about 10. Almost all of that is the test's 1 s piece wait, plus one 1 MiB piece through base64.
**Finding:** a smaller file saves nothing. `streamOf` stalls after `FIND_PIECE_BYTES + 64 KiB`, so only those bytes ever move; the rest of the 3 MB is never read. The piece size (1 MiB) is the protocol's and cannot be smaller, and the test's point needs one whole piece first.
**Built:** the test gets its own limit of 30 s, with a comment that gives the numbers (`apps/browser-extension/src/find.test.ts`, end of that test). Nothing it asserts changed.

## FR-747 — the reader's "library closed" test
**Read the product first.** The route ends the reader in the same commit: `packages/ui/src/routes/reader.tsx:382-392` returns the ended view instead of the Reader, so the page canvases and text layers leave with that commit. **But one canvas does not.** pdf.js's `TextLayer` measures text on a hidden canvas that it appends to `document.body` (`pdfjs-dist` 6.4.299, `TextLayer.#getCtx`). That canvas is removed only by `TextLayer.cleanup()`, which `PdfPages` called in a passive `useEffect` cleanup (`packages/ui/src/reader/PdfPages.tsx` ≈:381-387 before the change). React runs that cleanup a moment after the commit that shows "Library closed", in a later scheduler task when the time slice has run out under load. So the fault was a moment later, which explains a failure seen only under load. jsdom gives that canvas a nonzero size (300×150), so the test's document-wide check (`Reader.test.tsx:742`) sees it.
**Built:** `PdfPages.tsx` ≈:381-390. The unmount clean-up (`mounted = false`, `releaseAll()`, `TextLayer.cleanup()`) is now a `useLayoutEffect`. React runs layout-effect clean-ups of a removed tree in the same commit, so the canvas goes in the same step. It is a few lines, as the brief allows.
**Test:** `packages/ui/src/reader/PdfPages.test.tsx`, "FR-747: leaving lets go of every canvas in the same step that shows what replaces the pages, pdf.js's text-measuring one included". A host swaps `PdfPages` for a replacement whose own `useLayoutEffect` counts the connected, sized canvases in that same commit. It deterministically failed first ("expected 1 to be 0") and passes now. `Reader.test.tsx` is unchanged: its immediate check after the heading is now exact, by the product.

## FR-725 remainder — joining the lines of a Chinese or Japanese quote (`packages/ui/src/reader/geometry.ts`)
1. **Note marks in full-width digits — MENDED.** Full-width digits (U+FF10–FF19) were inside `CJK`'s `＀-ﾟ`. The first two alternatives therefore joined "。１" / "２０２０年" as text-to-text and skipped R507 c's sentence-end exception. `CJK` now leaves out U+FF10–FF19 (`geometry.ts:117-124`). They stay digits (`\p{Nd}`), so they follow exactly the rules for plain digits. Test: "FR-725 (R512): a note mark in full-width digits after a sentence's end…" failed first; split full-width numbers ("西暦２０"/"２３年", "令和５年１"/"２月") and digit-beside-text ("第"/"３章", "２０２４"/"年に") still join.
   *Side effect to note (corrected, R776 M1):* full-width digits split by a break now keep a space wherever plain digits would, as FR-725 (2)'s rule says. That covers two cases:
   - with no Chinese or Japanese text on either side: "２０２３\n２０２４" → "２０２３ ２０２４" (before: joined);
   - after Latin letters: "abc１\n２年" → "abc１ ２年" (before: "abc１２年").

   No existing test covered either case.
2. **A full-width space between a hyphen and the break — MENDED.** R507 d's step ran before the hyphen join and turned "self-　\n" into "self-　", so the hyphen regex never saw the break. The hyphen join now runs first (`geometry.ts` ≈:167-172). Its `\s*` takes the full-width space, as it already did for one at the start of the next line. A full-width space at a line's end with no hyphen is still kept. Test: "FR-725 (R512): a full-width space between a hyphen and the line's end…" failed first and passes now.
3. **A note mark after a closing bracket or quote with no sentence end before it — LEFT, because the rule cannot tell it from an honest number.** "「研究」1" / "2020年" (a note mark) and "『白書』20" / "23年版" (a title and its year, an honest split number, common in Japanese) are the same shape: a digit run right after a closing bracket, then digits and text on the next line. Only the printed size of the mark (superscript) tells them apart, and the text alone does not carry it. The existing test (R507 c's own case) already pins "「研究」20\n23年" → "「研究」2023年" ("A split number still joins, also after a closing bracket that ends no sentence"). A test now records that both shapes join: "FR-725 (R512): a digit run after a closing bracket with no sentence's end before it is read as a number…".
Every existing case in `geometry.test.ts` is untouched and passes.

## FR-740 remainder — the HTML strip's worker
**Probed:** on Node 22.23.4, a worker given `maxOldGenerationSizeMb: 256` reports a heap limit of 304 MB. With `--max-old-space-size=512` on the process it reports 560 MB, so the process-wide setting overrides the worker's cap, as it does for the sandbox.
**Built:** the notes, as ruled for the sandbox (R501, R506), in `packages/library/src/capture/browser-capture.ts` ≈:233-243 (the `HTML_STRIP_HEAP_MB` block) and the `stripHtmlSnapshot` doc. The notes now say:
- the cap is overridden by a process-wide setting; in the app each worker has 512 MB (`src-tauri/src/service.rs:116`);
- it is per thread, with at most two workers at once, so the service can approach three times 512 MB;
- a runaway strip still ends only its worker;
- the time budget holds whatever the setting;
- "never blocks … its memory" is replaced by what is true.

No behaviour changed.
**Test:** `packages/library/src/capture/html-strip.test.ts`, "FR-740: … a strip that grows without end ends only its worker, with the capture's existing sentence; the process strips again". It runs a child Node process with `--max-old-space-size=512` and the heap setting removed from NODE_OPTIONS (as the sandbox's test does). In the child, a time limit of 90 s and a resolver seam point the strip at a worker that allocates without end. The test expects:
- the child's heap limit is in [512, 1024) MB;
- the strip is rejected with `HtmlSnapshotRefusedError` "The page's HTML could not be processed, so only its screenshot was kept." (the sentence `captureBrowserPage` keeps beside the screenshot, `browser-capture.ts:133-137`) before the time limit;
- after the real resolver is restored, the same process strips a page again.

It takes about 9.6 s. It passed at once, as expected: the product held, and the item was about the notes. **Proved:** with the worker's `error` listener removed, the child process died of `ERR_WORKER_OUT_OF_MEMORY` and the test failed. Restored.

## NEEDS A RULING
- **FR-725, the closing-bracket note mark** (point 3 above): left as built. The options:
  - (a) keep reading it as a number, as now (recommended: a wrongly split year is worse than a note mark that runs on into a year, and R507 c's existing test already rules the bracket case this way);
  - (b) treat a digit run after a closing bracket like one after a sentence end. That would split "『白書』20"/"23年版" and would change R507 c's existing test.

## Found that the brief did not expect
- FR-747's cause is pdf.js's hidden text-measuring canvas on `document.body`, not the page canvases. It is fixed in `PdfPages`, which the reader's screen test imports.
- FR-631: the same lost-key-up fault applied to `held` (keys down when the dialog opened). Mended in the same step.
- FR-725 (1)'s side effect (full-width digits with no CJK text on either side now keep a space), stated above.

## Runs (last summary line of each; single files, `nice -n 10`)
- ui `src/components/VerificationBadge.test.tsx`: Tests 39 passed (39)
- ui `src/dialogs.r145.test.tsx`: Tests 42 passed (42)
- library `src/job-journal-paths.test.ts`: Tests 26 passed (26)
- library `src/worker-client.test.ts`: Tests 30 passed | 2 skipped (32)
- desktop `e2e/lifetime.test.ts`: Tests 19 passed (19)
- extension `src/find.test.ts`: Tests 94 passed (94)
- ui `src/reader/PdfPages.test.tsx`: Tests 18 passed (18)
- ui `src/screens/Reader.test.tsx` 59/59; `Reader.find` 25/25; `ReaderHandover` 3/3; `import/ReviewQueue.look` 18/18; `Reader.firstReads` 4/4; `Reader.highlights` 31/31; `Reader.keyboard` 43/43; routes `reader.firstReads` 7/7, `reader.find` 22/22, `reader` 13/13 (after FR-747; `Reader.highlights` and `Reader.keyboard` run again after FR-725: 31/31, 43/43)
- ui `src/reader/geometry.test.ts`: Tests 27 passed (27)
- library `src/service-support.test.ts`: Tests 31 passed (31)
- library `src/capture/html-strip.test.ts`: Tests 1 failed | 146 passed (147), four times. Each time the one failure was "stripHtmlSnapshot round 4 (R107) > the pre-scan is linear: 4 MB in well under a second" (a 700 ms bound; measured 808 to 1901 ms). It also failed run alone. The load average was 11.5 to 17.5 on 4 cores the whole time; I waited 25 minutes for it to fall below 6 and it did not. That test covers `html-strip.mjs`, which is byte-identical to the base (7a7125e). My change to `browser-capture.ts` is comments only, and the new FR-740 test runs in a child process before or after it, never alongside. **Not believed to be mine, but not seen passing here:** the coordinator's run after the join should confirm it.
- typecheck: `@ao/ui` exit 0, `@ao/library` exit 0, `@ao/desktop` exit 0. No CSS touched. No browser scenario run (the brief names none).
- `git status --short`: empty.


## Fix round (R776)
New head: d8d6718. One commit per point, base 577373b.

**1. I1 — `packages/library/src/capture/html-strip.test.ts` ≈:221-258 (c20411d).**
- The wall-clock bound is now 5 000 ms, with a comment: it guards linearity, not speed; the product's limit is the worker's 10 s; a quadratic scan of 4 MB takes minutes.
- Added without a clock: each of the five shapes at 4 MB takes less than 8× the processor time (`process.cpuUsage`, best of three; the floor for the 1 MB scan is 20 ms) of the same shape at 1 MB.
- Measured ratios: 2.45, 4.06, 3.99, 0.19 (`<div></x>` is refused early), 4.57. A quadratic scan gives 16.
- Test limit: 120 s.

**2. I2 — the same file ≈:292-311 (48d6ac5).** In that test only:
- `htmlStripTuning.timeoutMs = 120_000`;
- it is restored in a `finally` and by `onTestFinished`;
- the product's budget is unchanged.

**3. refman — `packages/library/src/import/refman.test.ts`, "adversarial inputs: linear parsing (1 MB each, < 1 s)" (139cf97).** Every test in this group guards that parsing is linear, not quadratic.
- **"BibTeX: unterminated entries"** (`"@a{".repeat(N/3)`, about 350 000 openings that never close) — CHANGED to 5 000 ms, with a comment.
  - It guards against a scan that goes back over the rest of the file for each opening. That would take minutes, so 5 s still catches it.
  - It yields few records, so work quadratic in the number of records does not apply. (It took 0.43 s with the mutation below.)
  - Runs: passed 3/3.
- **Left at 1 s:** "BibTeX: many entries" (≈52 000 entries), "RIS: many records" (≈42 000), "Zotero RDF: many items" (≈17 500), and "BibTeX: unterminated entries on lines" (≈105 000; not among the four named, but it fails the same way).
  - Each also guards against work quadratic in the NUMBER of records. With a cheap step that adds well under 5 s, a 5 s bound would no longer catch it.
  - Probe: I put `if (records.indexOf(r) < 0)` before the push in `refman.ts:458`, then restored it.
    - **Old 1 s bound:** would catch it (the files took about 1 s of processor time even before).
    - **5 s bound:** 3 of the 4 tests stayed under it; "on lines" went to 6.7–7.4 s.
    - **CPU ratio of the whole file against a quarter, which I tried:** caught RIS at a bound of 6 (7.97). It missed BibTeX "many entries" even at 6. RDF has its own parser, which this mutation does not reach.
  - So, per the ruling, these four are left unchanged. **They still fail from load:** 4/4, 4/4 and 1/4 in my three runs, at 1.5–2.7 s.
  - **NEEDS A RULING**, options:
    - (a) count the work: an exported counter of parser steps or records touched, asserted to be at most k × input size;
    - (b) a CPU ratio against a quarter-size file at < 6 plus 5 s. This catches strong item-quadratic work, not mild work;
    - (c) run them in a step without other load.

    I recommend (a). It is clock-free and exact, but it changes `refman.ts` and `zotero-rdf.ts` (a counter seam), so it is not mine to add unasked.

**4. M4 — `apps/desktop/e2e/lifetime.test.ts` ≈:97-118 (77618c6).** `expect(waits).toEqual([200])` in the four cases that look twice, including the "bad" readers of the readable-later case. `toEqual([])` stays where no second look is made.

**5. M3 — `packages/ui/src/components/FieldEvidencePopover.tsx:147-149` (d8d6718).** The comment now says: "A key still held across the blur sends repeated keydowns: where the platform marks them as repeats they are never taken; where it does not, the first one after the blur is taken as a fresh press." No behaviour change.

**6. M1:** corrected above, under FR-725.

### Runs (each alone, `nice -n 10`, three in a row; load 15–19 on 4 cores)
- `html-strip.test.ts`: 147/147 in 122 s, 147/147 in 131 s, 147/147 in 146 s. **3 of 3.**
- `refman.test.ts`: 4 failed | 138 passed (83 s); 4 failed | 138 passed (83 s); 1 failed | 141 passed (62 s). **0 of 3.** The only failures are the four tests left unchanged above (the "many entries", "many records", "many items" and "unterminated entries on lines" bounds of 1 s, at 1.5–2.7 s). "unterminated entries" passed all three.
- desktop `e2e/lifetime.test.ts`: 19/19 (12 s), 19/19 (12 s), 19/19 (13 s). **3 of 3.**
- ui `VerificationBadge.test.tsx`: 39/39.
- Typechecks: `@ao/ui`, `@ao/library` and `@ao/desktop` exit 0.
- `git status --short`: empty. The scratch files I made (`zzr21h-scale.test.ts`, `ratio.mjs`, the copies of `refman.ts` and `html-strip.test.ts`) were removed by name.

### Fix round (R776), second ruling: the four refman tests by ratio (3798a1c)
- **Change:** `packages/library/src/import/refman.test.ts`, the group "adversarial inputs: linear parsing". The `RATIO` table, `cpuOf` and `linearByRatio` sit beside `BIB_LIMIT`, and each loop has a one-line hook. These four tests now assert linearity by a ratio of processor time and have no wall-clock bound: "BibTeX: unterminated entries on lines", "BibTeX: many entries", "RIS: many records", "Zotero RDF: many items".
- **What each does:**
  - Parses n and 4n records made by the same generator: n = 40 000, or 50 000 for RDF, so that 4n stays within the export's limits of 200 000 records and 500 000 elements.
  - Times each parse alone with `process.cpuUsage()`, user + system, best of three.
  - Asserts that the n parse takes more than 20 ms, and that time(4n) / time(n) is below 8.
  - Also asserts that both files are read whole: 4n gives exactly four times the records of n. "on lines" is unreadable as a whole at both sizes, so there both give none. Without this check, a refusal at a limit would make the ratio meaningless; that happened in my first attempt at RDF 60k/240k.
- A comment says what the tests guard (work that grows faster than the input, including work quadratic in the number of records) and why they use a CPU ratio (a wall-clock bound fails on a busy machine). Each test has a limit of 180 s; the other tests in those loops keep the default.
- **Proof:** I injected an indexOf per record (`refman.ts:458`, and the same at `zotero-rdf.ts:287` for RDF, which has its own parser), then restored both with `git checkout --`.

| Test | Ratio with the injection | Without it (3 runs) |
|---|---|---|
| on lines | 13.71 (also 10.76 in an earlier run) — FAILS | 4.77 / 4.45 / 3.89 |
| BibTeX many entries | 10.38 (10.58) — FAILS | 3.94 / 3.97 / 4.22 |
| RIS many records | 8.91 (9.03) — FAILS | 4.26 / 4.40 / 4.32 |
| Zotero RDF many items | 8.14 at n = 50 000 — FAILS (7.73 at n = 40 000 passed) | 4.00 / 4.73 / 4.25 |

  RIS and RDF fail by a small margin. This mild quadratic adds about as much as the parse's linear cost at n, so the ratio sits near 8 rather than 16. RDF's items cost about four times as much each (about 38 µs), and its limits keep n from growing. A heavier quadratic step fails clearly.
- **What the old 1 s bound protected that a ratio cannot see:** a large constant or linear slowdown, for example every record becoming ten times slower, which a ratio does not see.
- **Runs** (`refman.test.ts`, three in a row, load 9–11): 142/142 in 160 s, 142/142 in 112 s, 142/142 in 131 s. **3 of 3.** Typecheck `@ao/library` exit 0; `git status --short` empty.
