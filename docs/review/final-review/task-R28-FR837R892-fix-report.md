# Round 28, Part 3: FR-837 (R892) fix round 2 on `fr-837-overwrite-retry` — the fixer's report

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/kg-22`, branch `fr-837-overwrite-retry`. Start: 2f9b255, clean.
Head now: f0df1f7. Not pushed. `git status --short` is empty.

Logs are in `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r28full/`, all
named `FR837R892-fix2-*` (and the typecheck log `FR837R892-fix-typecheck.log`). The mutation helper is
`FR837R892-fix2-mut.py` in the same folder: it applies one mutation, runs one test file, writes
`FR837R892-fix2-mut-<label>.log`, and undoes the mutation with `git checkout --`. After every mutation
`git diff` of the product files was empty.

## Commits

1. **9abbff1 (PRODUCT, M1)**: a lock after the library's close has begun removes the set-aside folder at once.
   `destroy-jobs.ts`, `endAtLock` only: its guard is now `if (e.settled) return;` instead of `if (e.over) return;`,
   and its comment says it also acts when a close has already begun to end the folder. One code line changed, the
   one-line comment became three lines (5 lines added, 2 removed in all). `endAtClose`, `settle` and the `Ends` wiring
   are not changed. The test is in the same commit.
2. **f76005f (tests only)**: unit tests in `destroy-jobs-retry.test.ts`: I1, I2a, I2b, I4, M5, and the M4 assertion in R6c.
3. **f0df1f7 (tests only)**: end-to-end tests in `fr834-destroy-ends-jobs.test.ts`: I3, I5, I6, R8c (M2's O6 part);
   R8a's wait (M2); the file's first delay of 1 s (M3).

## The product change (M1) and its test

- Test **M1** (`destroy-jobs-retry.test.ts`), the review's probe turned round: an owner holds a folder whose
  overwrite keeps failing (delays 5 s, so no try runs); the close's drain is started (it marks the folder ended and
  waits), then the stop is aborted with no await between. Asserts: right after the abort the set-aside path is gone;
  after the drain, still gone, `held()` is `[]`, and the name is out of `activeTemp`.
- At 2f9b255 it FAILED for the right reason: `expect(atLock).toBe(false)` received true (the folder was still at the
  set-aside path when the lock had answered). Log `FR837R892-fix2-M1-before.log`.
- After the change: 13 of 13 in the unit file (log `FR837R892-fix2-M1-after.log`), and 34 of 34 in the E file
  (log `FR837R892-fix2-M1-E.log`), before the commit.
- Why it is safe: after a lock has settled the entry, the close's `within(inFlight)` still waits, `removeBounded`
  finds nothing with the identity and returns, and `settle` returns at once (idempotent). For a folder in place the
  lock's `settle` puts the empty file back, and the close's `removeBounded` sees the empty file (another identity)
  and leaves it.

## The ruled tests-only points

Each was seen to fail under its mutation, by an assertion. Mutation logs: `FR837R892-fix2-mut-<label>.log`.

| Point | Test (file) | What it asserts | Mutation | Seen |
|---|---|---|---|---|
| I1 | I1 (unit) | The top is swapped under the set-aside name while the timer waits, then the lock: the new folder and its linked file are untouched, `held()` is `[]`, the name is out of `activeTemp`. | O1: `endAtLock` without its identity check | fails (the new folder is gone), log `mut-O1` |
| I2 | I2a (unit) | The top is swapped from inside `failFor` on its fifth call (the last try): `failFor` is called exactly 5 times; the plain removal after it leaves the new folder and its file untouched; the name is let go. | O2: `removeBounded` without its identity check | fails, log `mut-O2` |
| I2 | I2b (unit) | The top is swapped before the close's drain: the drain leaves the new folder and its file untouched; the name is let go. | O2 | fails (same run), log `mut-O2` |
| I3 | I3 (E) | Worker job in place (`renameFails` at the cut and the hand-over); before the next try another folder takes the place and renames work again. After the owner ends: no `worker-<id>-*` entry exists in `.tmp` (the other folder was never moved to a set-aside name), and its linked file still reads its own words. | O3: `moveOut` without its identity check | fails: a set-aside entry exists (`expected [ Array(1) ] to deeply equal []`), log `mut-O3` |
| I4 | I4 (unit) | `shredPath(dir, id, { carryOn: true })`; inside `failFor` on the sub-folder's first file the sub-folder is swapped for a symbolic link to an outside folder. The call rejects, both outside files still exist with their bytes, and the link is still there. | O12: the `folderStill` error other than ENOENT is kept and the walk goes on under `carryOn` | fails (`y.txt` overwritten and removed), log `mut-O12` |
| I5 | I5 (E) | A failed destruction leaves the job in its finish step; `kit.lib.close()` is called, then the job ends, and its first try fails. Within B + 1 s the folder is gone, `held()` is `[]`, the name is out of `activeTemp`; after all the delays and 200 ms there was exactly one try. | O10: `retention.ts` `closed: () => false` | fails: 5 tries, not 1, log `mut-O10` |
| I6 | I6 (E) | Tail path: worker that never answers, folder in place, the first try refused (so the destruction fails before its change). After the next try: both links read zeros, `held()` is `[]`, the place is an empty file, its name is held, and `mkdir -p <place>/out` is refused. | O5: `settle` without the empty file in place | fails (the place is not an empty file), log `mut-O5` |
| M2 | R8a (E, changed as ruled) | Before it looks at the place, it now waits until `held()` is `[]` or the place is no longer a folder. Nothing else changed in R8a. | (O6 no longer touches R8a: it passed under O6, see below) | log `mut-O6` |
| M2 | R8c (E, new) | The rename fails at the cut and at the hand-over and works at the next try. After `destroyRaw`: 2 renames tried, the folder held in place. After the next try: links read zeros, a 3rd rename happened, the first overwrite of the transcript was tried at `worker-<id>/out/…` and the second under `worker-<id>-<uuid>/out/…`; `held()` is `[]`. | O6: no `moveOut` in `tryAgain` | fails (`expected 2 to be 3`), log `mut-O6`. R8a passed in that run. |
| M3 | (E file) | `RETRY_DELAYS` is now `[1_000, 50, 50, 50]` through the existing `retrySeams.delaysMs`. The waits for the next try count from it: `NEXT_TRY_MS` (first delay + 1 s) replaces the four 1 s waits in R1, R8a, R8b and R10; R11's 2 s wait is now first delay + 2 s. No product seam was needed. | none (no new test) | — |
| M4 | R6c (unit, assertion added as ruled) | A spy on `heldTemp.delete` (an existing exported set; the job's end step frees the queue folder's name with it once) counts the calls for the folder's name: exactly 1. | finish handed to the owner also when not in place (`finish: finishJob`), so the end step would run twice | fails (`expected [ …(2) ] to have a length of 1 but got 2`), log `mut-M4-finish-twice` |
| M5 | M5 (unit) | A worker-like job whose set-aside path has nothing at it when `setAside` takes its identity (removed in between); after `endDestruction` the name is out of `activeTemp`, `held()` is `[]`, and the end step ran (`shredded` resolved). | O13: `finishJob()` alone when nothing is at the set-aside path | fails (the name stays in `activeTemp`), log `mut-O13` |

The equivalent mutants named for M4 were run against the unit file and survive, as the rulings accept:

- F8 (`settle` not idempotent): 18 of 18 pass, log `mut-F8`.
- M9 (no `over` check after the failed try): 18 of 18 pass, log `mut-M9`.
- F10b (no `closed()` check in `tryAgain`): 18 of 18 pass, log `mut-F10b`.

The first run of O1 (log `mut-O1`, overwritten by the second run) failed I1 by an `ENOENT` thrown from `stat`, not by an
assertion. I changed the new tests I1, I2a and I2b to check `existsSync(aside) && lstatSync(aside).isDirectory()`, and
ran O1 again: it then failed by assertion. R4's own `stat` line was not changed.

## The probe

- The review's probe for M1, turned round, is test M1. At 2f9b255 it showed the folder still at the set-aside path
  after the lock had answered; after 9abbff1 it is gone at that moment.
- No other probe was ruled.

## Test results at f0df1f7 (each file alone, foreground, nice 10, the package's own time-outs; no test timed out)

| File | Result | Duration | Slowest test |
|---|---|---|---|
| `destroy-jobs-retry.test.ts` | 18 of 18 | 3.0 s | R5, 489 ms |
| `fr834-destroy-ends-jobs.test.ts` (the E tests) | 38 of 38 | 63.0 s | "13. a job held in its finish step", 4098 ms; of the FR-837 ones R6, 3775 ms |
| `fr837-working-copies.test.ts` | 25 of 25 | 5.2 s | E3, 2074 ms |
| `worker-client.test.ts` | 30 passed, 2 skipped | 6.1 s | "rejects and kills the worker when it is not ready in time", 1234 ms |

Logs: `FR837R892-fix2-final-<file>.log`. The E file is 18 s longer than before, from the 1 s first delay (M3) and the
four new tests (each about 3.4 s).

Typecheck: `pnpm --filter @ao/library typecheck` exited 0 (`FR837R892-fix-typecheck.log`).

`src/repo/lock-mid-read.test.ts` was not run, as the brief says.

## Not done, or done in part

- **I3, in part.** The review asks that the other folder "keep its name and its bytes". Its bytes are kept, and it is
  never moved to a set-aside name (this is what O3 breaks, and the test catches it). That it keeps its NAME cannot be
  asserted without a product change: when the owner ends "not ours" for a worker job's folder in place, `settle` runs
  the job's end step, and the worker client's `releasePlace(tmp)` (`worker-client.ts:869`) then removes plainly what is
  at `worker-<id>`. In the test, the other folder is gone after the try, with its bytes intact in the hard link. This is
  the review's Q2, which the rulings note on the FR-837 entry. So I3's test asserts the bytes and the absence of any
  set-aside entry, and says in a comment why the name is not asserted. No product file was changed for it.

## Uncertain

- The M4 spy is on `heldTemp.delete`, the one observable action of the job's end step for a queue folder (the end
  step itself is a closure inside `destroyAside`). It counts runs of the end step only for a queue folder that is not
  in place; the design's "finish exactly once" for a folder in place is not reachable in the unit file, which has no
  `renameSync` wrapper. F8, M9 and F10b stay equivalent.
- M5 reaches deviation 4 by a set-aside path that has nothing at it when its identity is taken (`setAside` on a path
  removed in between). A folder removed AFTER its identity was taken goes through `shredPath`'s ENOENT return and the
  success branch, which frees the name already; O13 does not concern that case.
- I5 calls `kit.lib.close()` while the client's job is still in its finish step; the close returned normally and the
  job's run settled, in every run that included it (two full runs, and the O3, O5 and O6 mutation runs).
- The E timings (R1, R6, R7, R8a, R8b, R8c, I3, I5, I6) still rest on timers, now with a 1 s first delay; each passed in
  every run here that was not its own mutation (two full runs with the new tests, and the four mutation runs; other
  agents were running tests at the same time). None was run repeatedly on purpose.
- `fr834-review-fix.test.ts` was not run in this round (it is not in the brief's list); the product change does not
  touch what it pins (it changes only when a lock acts after a close has begun).

## git status --short

Empty at f0df1f7.
