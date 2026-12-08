# Closing check: branch `r28-small-engine` (worktree fr-833), head f3e560b

Verdict: **CLOSED**

The fix is one commit (f3e560b) that changes three test files and no product file. Every point the rulings took is done as ruled, each new test fails under its mutation, and nothing marked Not taken or Not in scope was done. No problems found.

## 1. Rulings against the fix

| Finding | Ruling | Done? |
|---|---|---|
| F1 service-level test, M12 | Taken | Yes. `transcription-jobs.test.ts` (service). Real route path: run, close, destroy through the retention route, reopen with the media helper, the row ends cancelled and the worker got one run only. |
| F2 path-only, asset live; path matches no asset | Taken | Yes. Both cases in the fr838 file, each fails once with INPUT_NOT_FOUND and a second resume does nothing. |
| F3 fallback guard | Taken | Yes. Two recordings, entity removed, first destroyed; the second goes to the worker, record ends done. |
| F4 M9 | Taken | Yes. `getSource` spy rejects once; record still fails once. |
| F4 M4 | One test if the helpers allow | Yes, a test was possible (linked file inside the library root). |
| F5 | Taken | Yes. fr835 file, rebuilding status with the handle open. |
| F6 | Accepted | Nothing done. |
| lock-mid-read | Not run by the fixer | Not run; I did not run it either. |

Product files in the diff 04372e8..HEAD: none. Only the three test files changed. No string in a product file changed; the diff has no innerHTML, colour or model name in the files. The commit trailers carry the session link; the model name in the Co-Authored-By line is whatever the fixer's session was given, which I cannot check from here.

Note on the fixer's uncertain point F2: it is right that the "asset live" case cannot fail under M8. I confirmed it passes under M8 and fails under the dropped status check. The "matches no asset" case fails under M8, as ruled, so the ruling's wording ("must fail under M8") is met by the pair.

## 2. Mutations (made again, test file run, file restored by git checkout)

| # | Mutation | File | Result | Caught by | Log |
|---|---|---|---|---|---|
| M4 | `!a.linked &&` removed from the path search | worker-client.ts | CAUGHT (1 failed, 8 passed) | fr838 "a LINKED asset (destroyed) lies: not taken for a destroyed copy" | r28-small-engine-close-1.log |
| M6 | `extras.input === undefined &&` removed | worker-client.ts | CAUGHT (1 failed) | fr838 "a transcription naming no recording ... rerun on the source's other recording and not cancelled" | close-2.log |
| M8 | final `return false` of the path search made `true` | worker-client.ts | CAUGHT (2 failed) | fr838 "path that matches no asset" and the LINKED test | close-3.log |
| M9 | `catch` returns `true` | worker-client.ts | CAUGHT (1 failed) | fr838 "when reading the sources fails" | close-4.log |
| status | `if (asset) return true` (status check dropped) | worker-client.ts | CAUGHT (1 failed) | fr838 "file removed outside the app while its asset is live" | close-5.log |
| M12 | `s.index` removed from the transcriptionRerun call | apps/library-service/src/transcriptions.ts | CAUGHT (1 failed, 40 passed) | service transcription-jobs "the service's rerun leaves the index's jobs row cancelled, not queued" | close-6.log |
| M18 | `!s.index.isOpen` removed from the guard | apps/library-service/src/routes/sources.ts | CAUGHT (1 failed, 3 passed) | fr835 "a rebuild running with the index handle open" | close-7.log |

All logs are in /tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r28/.

## 3. Reading the new tests

- F1 test: asserts what its name says. Before the rerun it checks the row is queued or running (the fixer's note is right that the claim leaves it running); after, cancelled, and one worker run in total. It waits with `until` polls and `idle()`, not fixed sleeps; no timing dependence beyond the helper's own polling. It cannot pass for the wrong reason: it failed under M12.
- F2 tests: both assert one INPUT_NOT_FOUND failure, the journal entry, and that a second resume returns nothing. Sound. The strict worker really fails a missing input, so the failure is not an artefact of the stub.
- F3 test: asserts the second recording only was sent, no error, and a done record. Fails under M6.
- F4 M9 test: asserts the spy was called, so it cannot pass without the throw being reached; fails under M9.
- F4 M4 test: asserts a linked asset exists first, then fails once; fails under M4.
- F5 test: asserts status 200, total 1, the item title and the exact rebuilding status; fails under M18.
- None uses a wall-clock sleep.

## 4. Test runs (one file at a time, nice -n 10, foreground)

| File | Result | Slowest test |
|---|---|---|
| packages/library/src/fr838-destroyed-input-rerun.test.ts | 9 passed | 220ms ("a record whose input still exists ... runs as before") |
| apps/library-service/src/transcription-jobs.test.ts | 41 passed | 3.7s (N-5 close in the middle of a rerun of many jobs) |
| apps/library-service/src/fr835-sources-during-swap.test.ts | 4 passed | 307ms ("the index handle closed while a rebuild runs") |

No time-out occurred; no re-run was needed. `tsc --noEmit -p packages/library`: exit 0. `tsc --noEmit -p apps/library-service`: exit 0.

## 5. State

`git status --short` empty; HEAD f3e560b. No probe file was created. Nothing committed or pushed.

## Problems

None.
