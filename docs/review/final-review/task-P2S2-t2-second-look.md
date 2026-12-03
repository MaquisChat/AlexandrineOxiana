# Task P2S2-T2 — second look at the fix round `1b9b25f..8e3b694`

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/p2s2-t2`, branch `p2s2-t2-page-text`. Reviewer changed no product code and committed nothing.

## Verdict: READY WITH FIXES

0 Critical, 1 Important (F1, NEEDS A RULING), 3 Minor (F2 to F4). Rulings 1 to 7 are built as ruled; ruling 8's items are not built (no UI file and no change to the JSDOM-options pin in the range). Nothing else changed, apart from the quiesce disposal that R854 accepted. The fix round itself holds under every probe. F1 is a gap that the new background job opens in the retention path, which this round did not touch.

## Check 1: removed or changed test lines
- page-text.test: the "no article" and "shorter than 500" expectations now compare with `wholeOf` (the real markupToText plus the worker's cut): equivalent. The old fallback test, "out of time / out of memory / fails / nonsense → whole page, event loop keeps turning", is split into the "second run" describe. Each case is kept, the event-loop tick check included; the missing script now gives none, as ruled. The pool test's two over-limit pages now expect no text, as ruled. The 1,000,000 cut's whole-page half now uses the real worker's second run. The hostile-pages bound went from 15+10 s to 15+10+10 s, a loosening that the second run's own budget justifies. The worker's import list now names `markup-text.mjs`. No assertion was weakened beyond what the rulings changed.
- derived-text.test and browser-capture-sealed.test: only imports, plus two added `await pageTextIdle`. browser-capture-text: the "worker out of time" test was renamed for the second run, and every test awaits `pageTextIdle`. server.test: one test added.
- The users of the moved functions pass with their test files unedited: extract 43 passed + 2 skipped, title-like 247, zip 11, sidecar 19, index 61.

## Point 7 table: where a `page-text` asset travels
| Path | Result |
|---|---|
| Project export | PASS. The `.txt` page-text is exported under `files/derived/`, and the source's `.md` names it. In an encrypted project it is decrypted into the export, by design (R91/R92, as for OCR text). The plain-project probe was refused by the test governance's location rule, which is unrelated. |
| Project import | No such path in the engine. The export is one-way. |
| Backup / restore | PASS (P7). Plain and encrypted. A backup taken while a worker is held is not held (41 to 66 ms) and restores without the text. A backup taken after the text restores with it (sealed in the encrypted project), and search finds it. The encrypted backup holds no plain word. |
| Participant withdrawal | The withdrawal itself destroys nothing: it queues review entries. Destruction goes through `destroyRaw` or `deleteSource`. |
| destroyRaw(includeDerived), finished while the job runs | PASS (P1b): nothing is stored afterwards (the parent check refuses). |
| destroyRaw(includeDerived), plan taken before the text lands | **F1**: the page-text survives, plain and searchable, and the certificate omits it. |
| deleteSource while a job waits or runs | PASS (P2). |
| Project deletion | No such path in the engine. |

## Mutation table (mine, each alone, restored with `git checkout`)
| # | Mutation | Result |
|---|---|---|
| X1 | `disposePageText` keeps the stopped job set (`jobsOf.delete` removed) | **survived** (F3): after a move refused after the quiesce, no capture gets text until a restart |
| X2 | `exit` handler removed from `inWorker` | survived, equivalent in practice (a worker that exits silently would hold its slot until the budget; the real worker only fails through `error`) |
| X3 | `inWorker` starts a worker for an already-stopped job | **survived** (F4): a locked project's worker could run to its budget, in a microtask-wide window |
| X4 | text queue's waiting limit removed | killed (1, page-text.test only; see F2) |
| X5 | worker answers `""` instead of `null` for an empty whole page | survived, equivalent in output (costs a needless second run) |
| X6 | TOO_LONG measured in UTF-8 bytes | killed (1) |
| X7 | 3 workers at once | killed (1) |
| X8 | second run asks for Readability again | killed (14) |
| X9 | merged path does not start the text | survived, equivalent (a merged source is the downloader's, so `pageTextApplies` is false: that call never makes text) |
| X10 | close drain `holdsTurn: () => true` | killed (14) |
| X11 | freed slot served synchronously | killed (1, lock test) |
| X12 | no early `lockStop.aborted` return in `pageTextJob` | survived, equivalent (the slot refuses a stopped signal) |
| X13 | worker output piped to the process | killed (1) |
| X14 | job's catch removed (rejects unhandled) | killed (the run never finished: stopped after 600 s; not a clean failure) |
The review's survivors: M4 killed (5), M7 killed (1), M11 nothing to apply (the line is gone), M11b killed (1), M12b killed (2).

## Measurements
- Answer time, 3.8 MB page: with a held text job 1.5 to 1.9 s; social post with no job (as every capture was at 0c8d831) 1.6 to 1.8 s. Unchanged within noise. The route and the result type are unchanged since 0c8d831.
- Longest event-loop block: the fixer's U+00A0 capture test gave 19, 20 and 18 ms over 3 runs (job 6.0 to 6.8 s). My `pageTextOf` probes gave U+00A0 177 ms once and then 23 ms; nested 5 MB tags with Readability timing out and the second run 26/19 ms; `&amp;` 25/13 ms; forced second runs 9 to 50 ms. All under 250 ms. The one 177 ms reading shows the margin is not always wide on this machine.
- Calls of `markupToText` on the main thread: 0 in all three files (counted by the tests' own mock, per test; the mutation B10 kills it).
- Close with 2 running held workers and 1 waiting: 1 ms; beats in the window after it: 0. A close that lands inside `addDerivedText` refuses the change whole (P4, 0.7 s). A lock inside it does the same (P3). The audit verifies.
- Move and quit (server.test R847): the whole test takes 4.5 s, so both are under that. No worker runs at the copy, and nothing of the text reaches either location. A waiting job during a move was covered only at the library level (the same stop).
- Heartbeat tests: page-text 39/39 on 3 of 3 runs, browser-capture-text 15/15 on 3 of 3. Margin: a live worker gives about 40 beats in the 400 ms window, and the allowance is 1. The risk is a terminated worker whose queued messages arrive after the 200 ms grace; not seen.
- Heap after a lock (P8): the page's word is gone; the control without the lock shows it 4 times.

## Runs
page-text 39/39 ×3; browser-capture-text 15/15 ×3; derived-text 13/13 ×3; browser-capture-sealed 16/16; index 61/61; extract 43 + 2 skipped; title-like 247; zip 11; sidecar 19; service capture-routes 11/11; server.test R847 1/1 and "R847|move" 30/30; both typechecks clean; the build into scratch (106.4 MB, both worker probes pass; folder removed by name); smoke passed ("saved page's text made … from the folder"). `git status --short` is empty.

## Not checked
- The 30 s Chrome service-worker rule and a real browser.
- A full disk.
- The Mac build.
- A move with a WAITING job, at the service level.
- `server.test.ts` in full (only its R847 and move tests).
- `capture-queues.test.ts`, browser-capture-legal and browser-capture-fallback.
- The plain-project export, which the test governance refused.
- A heap check for the unencrypted close path.

## Findings so far
- **Important (NEEDS A RULING) F1: a destruction "with derived files" whose plan is taken while the page's text job runs leaves the page-text alive.** `retention.ts:351-381` (`destroyRawLocked`) builds the set of files to destroy (the original, plus derived files with `includeDerived`) BEFORE the change, then reads the backups and old copies, then calls `destroyProjectAssets`; `repo/destroy.ts:117-123` destroys only the planned ids. A page-text stored in between (the job runs for up to 25 s after the capture; the maintenance lock does not hold ordinary changes) survives. Probe P1 (a captured page linked to a participant; the destruction's change held by a hook until the job stored its text): after `destroyRaw(..., { includeDerived: true })` the html-snapshot is destroyed, the page-text is `live`, its file is on disk in the clear (plain project), search finds it, the certificate lists only `html-snapshot`, and the audit verifies. Cost: a researcher who destroys a page (e.g. after a participant's withdrawal) is told by the certificate that the raw page and what was derived from it are gone; the page's whole text stays, searchable and in the next backup. Same shape exists for OCR text in principle, but the page-text job makes the window routine (right after every capture). Options: (a) take the derived closure again inside the change (`destroyAssets` re-reads `cur`; with `includeDerived` it adds every live child of a planned id), (b) refuse the destruction's change if the source gained a derived child since the plan, (c) accept and record. Recommendation (a): small, inside the change, covers OCR too.

- **Minor F2: the "twenty captures at once" test does not test the page-text queue's limit.** `browser-capture-text.test.ts:303-319`. Twenty captures at once also fill the page CLEANER's pool (2 + 8), so 10 of the 20 keep no html-snapshot at all (probe P12: 10/20 with html, 10 `htmlNote`s); the 10 that reach the text queue are exactly 2 running + 8 waiting. Removing the text queue's waiting limit (my X4) leaves that test green; only `page-text.test.ts`'s pool test kills it. Cost: none today (the limit is held by the other test), but the test's name claims a rule it does not show. Fix: 12 captures with the cleaner tuned wider, or count on the text queue only.
- **Minor F3: `disposePageText`'s reset ("a job asked for afterwards starts afresh") is untested.** `page-text.ts:286` (`jobsOf.delete(lib)`); my X1 (line removed) leaves every test green, including the service's move tests. P11 shows the built code is right (a capture after the disposal gets its text). Without the line, after a move refused after the quiesce (the library stays open in the same session), every later capture would silently get no text until the app restarts. Fix: one test, dispose then capture then text.
- **Minor F4: the guard `if (signal.aborted) return reject(new Stopped())` at the top of `inWorker` is untested** (`page-text.ts:150`; my X3 survives). Reachable only when the stop lands in the microtask gap between the slot's grant and the worker's start; then a listener added to an already aborted signal never fires and the worker of a LOCKED project runs to its 15 s budget with the page. Narrow; a seam test that aborts in that gap would hold it.

## Progress log
- Read brief, review, fix brief, fix report, the product diff.
- Runs (first pass): page-text.test 39/39 (58 s); browser-capture-text 15/15 (31 s; its own measure: job 6.0 s, longest block 19 ms); derived-text 13/13.
- markup-text.mjs compared with scan.ts/names.ts at 1b9b25f: identical token for token apart from the type annotations, the `Memo` interface, and two non-null `!` (`s[q]!`, `s[i]!`) dropped. The .d.mts signatures are the old ones (`maxChars?: number` for the old default parameter). One implementation: names.ts and scan.ts re-export it; the worker imports it.
- page-text-testing.ts: imported only by two test files; not in `src/index.ts`; the package exports only `./src/index.ts`. Same pattern as the existing `capture/testing.ts` and `import/proxy-testing.ts`.
- Check 2 (review's survivors): M4 killed (5 tests fail across page-text + browser-capture-text); M7 killed (1, derived-text); M11: the line no longer exists (the threshold lives only in the dom module), nothing to apply; M11b killed (1, the exact-500 test); M12b killed (2).
- Capture route (`routes/capture.ts`) unchanged since 0c8d831; `browser-capture.ts` vs 0c8d831 is additions only (the import, two `startCaptureText` calls, the function): the result type and value are those of 0c8d831.
- Probe file `packages/library/src/capture/second-look-probe.test.ts` (removed afterwards). Results:
  - P1b destroyRaw(includeDerived) completed while the job runs: html-snapshot destroyed, no page-text stored afterwards, no file, search 0 (the parent check refuses). PASS.
  - P2 deleteSource of a running job's source and of a waiting job's source: neither stores; no file with their text; search 0; audit verifies; the third capture's text is stored. PASS.
  - P3 lock right after `addDerivedText` starts (encrypted): refused whole: no page-text, no file under `.tmp`, nothing plain, audit verifies. PASS.
  - P4 close right after `addDerivedText` starts (plain): refused whole (LibraryClosedError), no page-text file, no record, no txn marker; close + job 0.7 s. PASS.
  - P5 longest event-loop block through `pageTextOf` (run twice): 5 MB U+00A0 7.7 s, no text (all white space), block 177 ms on the first run and 23 ms on the second (the 177 ms was once, on the busy machine); second run only 50/12 ms. 5 MB nested tags: 16.0 s (run (i) times out at 15 s, run (ii) gives the whole page, 999,999 chars), block 26/19 ms. 1 M `&amp; `: 2.7 s readability, block 25/13 ms. Forced second run (timeoutMs = 1): 0.5 to 1.8 s, blocks 9 to 50 ms. All under 250 ms, but the margin on the first U+00A0 run was not wide.
  - P6 answer time, 3.8 MB page: webpage with a held text job 1475/1908/1743/1696 ms; social post (no job, as every capture was at 0c8d831) 1619/1740/1687/1793 ms. No added time within noise (the strip dominates).
  - P7 backup while a worker is held: 66 ms (plain), 41 ms (encrypted): not held; that backup restores WITHOUT the text (consistent, never half); a backup after the text restores WITH it (sealed `.enc` in the encrypted project, not plain on disk), and search finds the restored copy. The encrypted backup file holds no plain word. PASS.
  - P8 heap snapshot after a lock of an encrypted project with 2 running and 1 waiting job, after GC: the page's unique word occurs once (the probe's own variable); control without the lock: 4. Nothing of the page held after the lock. PASS.
  - No `unhandledRejection` / `uncaughtException` in any probe test.
- No project deletion exists in the engine (no route, no repo method); a participant's withdrawal destroys nothing (it queues review entries; the researcher then removes the source with `deleteSource` or destroys raw data with `destroyRaw`). Project export is one-way ("open formats"; `isDerivedText` takes the `.txt` page-text, decrypted, as for OCR, by design R91/R92); there is no project import.
- Move: `state.moving` is set before quiesce and the preHandler refuses every non-GET request with 503 while it is set, so no new capture (hence no new text job) can start during the copy. PASS on the coordinator's question.
