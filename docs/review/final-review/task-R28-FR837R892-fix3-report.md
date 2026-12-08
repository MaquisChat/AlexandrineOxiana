# Round 28, Part 3: the tests-only fix of Ruling QB on `fr-837-overwrite-retry` (L-3, L-4, L-5)

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/kg-22`. At the start the head was f0df1f7 and the status was
empty. The new head is **ee66614**, one tests-only commit. It changes only
`packages/library/src/destroy-jobs-retry.test.ts` and `packages/library/src/fr834-destroy-ends-jobs.test.ts`. Nothing
was pushed. L-1 and L-2 were not touched.

The logs are in `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r28full/`
and are all named `FR837R892-fix3-*`.

## L-3: done

- **Where.** The probe A1 was a unit-level test with `renameSync` wrapped as in the E file. So it went into the unit
  file `destroy-jobs-retry.test.ts`, in the first describe, before M5. The unit file now wraps `renameSync` in the same
  way as the E file (pass-through unless a test sets `hooks.renameFails`). Its `afterEach` clears the hook.
- **Test name.** "I7. a folder left in place (its rename refused), locked while its timer waits: when the lock has
  answered the folder is gone, the place is the empty file and its name held".
- **What it does.** A worker job's folder `worker-<id>` holds two files. Its rename is refused, so the cut leaves it in
  place. The overwrite of `a.txt` always fails, and the delays are 5 s. After `endDestruction`, the test asserts that
  the owner holds the place and that the place is still a folder. Then it aborts the lock stop.
- **What it asserts.** Right after the lock and again 200 ms later, the place is an empty file. Its name is still in
  `heldTemp`, and the owner holds nothing. It is the probe A1, plus one check before the lock that the place is a
  folder.
- **Plain run.** 19 of 19 passed (log `FR837R892-fix3-1-unit.log`).
- **Under L7** (in `endAtLock`, `settle(e)` moved before the `rmSync`). I7 failed alone, by an assertion: "expected
  false to be true", at `destroy-jobs-retry.test.ts:404`. That is the check right after the lock. 1 failed, 18 passed
  (log `FR837R892-fix3-2-L7.log`). `destroy-jobs.ts` was restored with `git checkout --`, and the status was checked
  afterwards.

## L-4: done

- In I5, the `settleWithin` condition also waits for `!activeTemp.has(aside[0]!)`.
- No assertion was changed.
- In the O6 run below, I5 passed. In the second look's O6 run it had failed through this race.

## L-5: done

- `NEXT_TRY_MS` is now `RETRY_DELAYS[0]! + 3_000`; it was `+ 1_000`. Its comment now says three seconds.
- R11's wait is now `RETRY_DELAYS[0]! + 4_000`; it was `+ 2_000`.
- Nothing else changed in those tests.

## Spot check O6: done

- **Mutation.** In `tryAgain`, the line `if (e.inPlace) moveOut(e);` was removed.
- **Result.** The E file failed in R8c alone: "expected 2 to be 3", at `fr834-destroy-ends-jobs.test.ts:1359`
  (`renames`). It ran 37 passed and 1 failed in 62.4 s (log `FR837R892-fix3-8-O6.log`).
- **Restore.** `destroy-jobs.ts` was restored with `git checkout --`, and the status was checked afterwards.

## Runs at the final content (each file alone, in the foreground, at nice 10)

| File | Log | Result | Duration | Slowest test |
|---|---|---|---|---|
| `destroy-jobs-retry.test.ts` | `FR837R892-fix3-3-unit.log` | 19 of 19 | 3.38 s | R5, 484 ms |
| `fr834-destroy-ends-jobs.test.ts`, run 1 | `FR837R892-fix3-4-E-run1.log` | 38 of 38 | 81.0 s (14 s of it transform and collect, cold) | "13. a job held in its finish step", 4100 ms |
| `fr834-destroy-ends-jobs.test.ts`, run 2 | `FR837R892-fix3-5-E-run2.log` | 38 of 38 | 62.9 s | "13.", 4133 ms |
| `fr834-destroy-ends-jobs.test.ts`, run 3 | `FR837R892-fix3-6-E-run3.log` | 38 of 38 | 62.7 s | "13.", 4130 ms |
| `fr837-working-copies.test.ts` | `FR837R892-fix3-7-wc.log` | 25 of 25 | 4.92 s | E3, 2063 ms |
| typecheck `@ao/library` | `FR837R892-fix3-typecheck.log` | exit 0 | | |

Every run passed. No older test failed its speed limit, so no test was run a second time.

## Stopped or uncertain

- Nothing was stopped, and no command was refused.
- One choice to note. The unit file gained a `vi.mock` of `node:fs`. It only wraps `renameSync` and passes calls
  through, but it does apply to every module the file loads. All 19 tests pass with it.

## `git status --short`

Empty, at ee66614.
