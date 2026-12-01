# Round 18, batch C (FR-776): review

Worktree `.claude/worktrees/kg-3a`, branch `t18-c-watch`, range 765e02b..0b12d1b (tests only).

## Verdict
**READY WITH FIXES.** The diagnosis of the test is right and complete for R699, and the mend of the test is deterministic. But
the report's answer to the product question is wrong: a stop of a watch is NOT bounded in every case (I1). It is an
older limit, not made by this batch, and it needs a ruling, not a change in this batch.

## The diagnosis, checked
Who waits on what in the hang (old test, interleaving B): the bring-in's look answers first, so its job is the one in
hand: `live.exclusive` job (watch.ts:2568-2584) → `await flush()` (:2574) → `flushing` chain → the mocked
`recordWatchedFiles`, held on `held`. The keep's look answers second (`++looks === 2`), so its job is queued and the
stop (setImmediate) refuses it (`jobs.splice`, :2531). The test awaits `second` (the bring-in), which waits on the held
write; `letGo()` is the line after it → the 90 s test limit. `afterEach` → `svc.close()` → the watch's `stopWith` →
`await loopDone` (:2536) → the same job → the same held write; vitest runs `onTestFinished` after `afterEach` → the 60 s
hook limit. Then `letGo` runs, the close returns, and the old `afterEach`'s `svc = undefined` (and `rm(tmp)`) lands in
the next test, which had already used `svc` for its library, project, PDFs and add, and failed at :1042 78 ms in — exactly
the R699 output (`verify-N18-root-test.out` lines 83-92, 5476-5507).

**Probe (mine, removed):** the 765e02b test file with the keep's look held until the bring-in's look had answered, test
limit 20 s, `--hookTimeout 10000`: "PROBE bring look answered first", "PROBE stop", then "Test timed out in 20000ms",
"Hook timed out in 10000ms". Reproduced.

**A second interleaving?** I found none that gives the same symptoms in the new test. The new order rests on no count:
`watchOrigins` is called only by the two routes (routes/watched-folders.ts:835, :873); each look's answer resolves its own
waiter on `setImmediate`, after the route's microtasks have pushed the job (route → `settleWatchedFile` /
`bringInNewVersion` → `act` → `exclusive` push are synchronous after the await). The bring-in is asked only after the
keep's job is pushed, and the keep's job always blocks on a held write (its `flush()`, else its own settle write), so the
bring-in can never be the job in hand. If the loop is busy elsewhere when the keep is pushed, both are queued and both
refused by the stop: the asserted 409 still comes from `WatchStoppedError` (the gate-stuck path and the stopped-watch
standalone path give other answers). No hang in any of these.

## Findings

### Important
**I1. A stop of a running watch can wait without bound on a file read in the watched folder.** The act in hand (a
bring-in, `bringInNewVersion` → `f.attach`, watch.ts:2840) and the watch's own import (`importNext` → attach) read the
file through attach's own, ungated calls: the type sniff, `sha256File(real)` (attach.ts:446), the metadata and the copy
— inside the project's store turn, which "once its turn has begun … is awaited" (attach.ts:467-470). `stopWith` awaits
`loopDone` (watch.ts:2534-2537); `gate.giveUpNow()` (:2527) only gives up a GATED call. So a file judged local on a
network share or a mounted cloud folder that stops answering mid-read holds the watch's stop, and with it a project's
lock, the library's close and the app's quit, for ever (the store turn holds the library's close too). The report says
the stop "waits for exactly one thing … its register write"; that is not so. Known in part: watch.ts:34-37 ("attach's
own reads of a file judged local are not time-limited … holds the project's store queue", review M2; LEDGER W2 report,
line 1016), but its effect on stop / lock / close / quit has never been ruled on. How I know: by reading only (not
forced). Smallest mend (NEEDS A RULING): give `createAttach` a read seam that a watched folder fills with its gate, so
each open/read/close of the watched file is a `gate.call` under the folder's limit; the stop's `giveUpNow()` then
rejects the read in flight, the act ends with `FolderNotAnsweringError` before its store write, and the folder counts as
"not answering" (A6) as for every other call.

### Minor
- **M1.** watch.test.ts, new FR-776 test (≈2203-2246): with the queued job not refused (mutation 2 below) it fails only
  by its own 40 s limit, and then `afterEach` hits its 30 s hook limit: `letGo` is in a `finally` of the abandoned test
  body, and `afterEach`'s `w.stop()` waits on the held write — the R699 shape, in the library file; a late `afterEach`
  then closes `lib` and removes `tmp` of the next test (module-level). Only when the product is broken. Fix: also
  register `onTestFinished(letGo)` and let go at the start of `afterEach`, or race `bringing` against a short limit.
- **M2.** Same test: `expect(timeline, "the stop waits for the act in hand").toEqual([])` is an assertion that something
  has not happened yet; it is not what catches mutation 1 (the final timeline does), so it is harmless but proves
  nothing. `await w.stop(); expect(asked.length).toBe(writes)` is vacuous (the second `stop()` returns the same promise).
- **M3.** watched-folders-routes.test.ts ≈1018-1027: if a look rejects, its `setImmediate` is never scheduled and
  `firstQueued` never resolves: the test runs to its 90 s limit (the close is now clean). Fix: schedule the release in a
  `finally`.
- **M4.** Same test: the comment says the second act is "queued behind the first's" job in hand; nothing asserts that the
  first ran (its answer is not checked; if the loop was busy both are refused). Not a lost assertion (765e02b did not
  check it either).

## Question by question
1. Diagnosis: right and complete for all three symptoms (above). No unmended second interleaving found.
2. Product: not bounded in every case (I1). The register-write case the report discusses is real but bounded in practice.
3. The mended test: every assertion of 765e02b kept (second's 409 + sentence, one original, `letGo`, `await first`);
   the refusal is really produced by the stop; the order is deterministic (no count, no timer).
4. `afterEach`: it takes its own values before the close, so a late close touches nothing of the next test. A close
   that runs past its limit still leaves that service running beside the next test (as before). Every test in the file
   that holds a promise on which the close waits now uses `letGoAtEnd` (R551 M5, `changedInMemoryOnly`, R497 c two
   folders, FR-741 (2)); the `holdFs` holds are folder calls the stop gives up; the I-B `repo.mutate` hold (≈1523) is
   released inside the test before any assertion.
5. The guard test: fails under both mutations (below); one of them only by timing out (M1); M2.
6. Other tests of the same shape: the implementer's answer holds for the existing tests (watch.test.ts holds at
   739-3468 are folder calls, downloads, or a `repo.mutate` freed in-test; watch-closing.test.ts holds a lookup). The new
   guard test itself has the shape when it fails (M1).

## Mutations (all restored; `git status --short` empty)
- Guard, unmutated: passes, 1.8 s.
- watch.ts:2534 `if (!inside)` → `if (false)` (the stop does not wait for the loop): guard FAILS on the final timeline
  (`"stop returned"` before the act's write).
- watch.ts:2531 `for (const j of jobs.splice(0)) void j();` removed (the queued act not refused): guard FAILS — test
  timed out in 40000 ms, then "Hook timed out in 30000ms" (M1).
- Old route test with interleaving B forced: reproduced the 20 s / 10 s hang (above).

## Runs
- `watched-folders-routes.test.ts` alone, once (load 3.7-4.5): 59 passed, 130.6 s; FR-741 (2) 5.4 s.

## Not checked
- I1 was not forced (no stalled network mount here); by reading only. Real cloud and network folders on a Mac.
- The other library watch test files were not re-run (only the guard, filtered).
