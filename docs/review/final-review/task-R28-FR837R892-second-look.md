# Round 28, Part 3: second look at FR-837 (R892) on `fr-837-overwrite-retry`

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/kg-22`. At the start the head was f0df1f7 and
`git status --short` was empty. At the end they are the same: the head is f0df1f7, the status is empty, and nothing was
committed or pushed. Every mutation was undone with `git checkout --`, and the status was checked after each one. The one
probe file, `packages/library/src/zz-probe-FR837R892-look-1.test.ts`, was removed by its exact name. Its source is kept
as `FR837R892-look-probe-1.test.ts.txt` in the scratch folder.

The logs are in `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r28full/`.
They are all named `FR837R892-look-*`. The mutation helper is `FR837R892-look-mut.py` in the same folder.

**Verdict: NOT READY.**

The ruled points are all done, or stopped as the rulings allow. Every new test fails under its mutation.

However, the M1 mend opens a new fault for a folder left in place (L-1). Take a lock that comes after the close's drain
has begun its removal:
- The lock puts the empty file back.
- The drain's removal, which is already under way, then deletes that empty file.
- The place ends with nothing at it, while its name is still held.

The same loss of the empty file also happens without a close, when a lock lands during a retry's own final removal
(L-2). That case has been in the branch since 2f9b255.

Both are product faults. Both need the same kind of mend.

## Step 1. The ruled points

| Point | State | Notes |
|---|---|---|
| M1 (product) | done | It is in commit 9abbff1, its own commit, together with its test. Only `endAtLock`'s guard changed (`e.over` became `e.settled`) and its comment. `endAtClose`, `settle` and `Ends` are untouched. The test fails with the old guard (log look-02). For a set-aside folder it holds (probe A3). For a folder in place it opens L-1. |
| I1 | done | Fails under O1 (log look-03). |
| I2 (I2a, I2b) | done | Both fail under O2 (log look-04) and under my own L6 (log look-14). |
| I3 | done in part, STOPPED as allowed | The bytes are kept, and the other folder is never moved to a set-aside name. Its name cannot be asserted without a product change (the review's Q2, which the rulings note). It fails under O3 (look-19) and under L5 (look-24). |
| I4 | done | Fails under O12 (look-05). It covers only a swap for a symbolic link. See L-6. |
| I5 | done | Fails under O10 (look-23), but its wait is a race. See L-4. |
| I6 | done | Fails under O5 (look-21). One mutation run failed it at a line O5 does not touch (look-20). See L-5. |
| M2 | done | R8a waits as ruled. R8c is new and fails under O6 (look-22: "expected 2 to be 3"). |
| M3 | done | Done through `retrySeams.delaysMs` in the test file only. `RETRY_DELAYS_MS` is still `[2_000, 10_000, 60_000, 300_000]`. The only product diff in the fix round is the `endAtLock` guard and its comment. |
| M4 | done in part, as ruled | The spy is on `heldTemp.delete`. It fails under "finish also when not in place" (look-10). The accepted equivalent mutants F8 (look-07), M9 (look-08) and F10b (look-09) still survive. |
| M5 | done | Fails under O13 (look-06). |
| M6, Q2, Q3 | noted, nothing built | As ruled. |

- **Bounds.** The one product commit stays inside the bound the rulings set. The two tests-only commits (f76005f and
  f0df1f7) touch no product file. Nothing else changed.
- **Typecheck.** It exits 0 (log look-typecheck).

## Step 2. Attacks on the mend

Probe file `zz-probe-FR837R892-look-1.test.ts`, run in log look-probe-1. It is a unit-level test with `renameSync`
wrapped as in the E file. The `node:fs/promises` `rm` is wrapped so that a lock can be made to land just after a removal
has started.

- **A1 (control). A folder in place and a lock alone.** The place is the empty file and its name is held, right after
  the lock and 200 ms later. It passes.
- **A2. A folder in place, and a lock that lands just after the close's drain started its removal.**
  - At f0df1f7 the result was `file->nothing` in 20 of 20 rounds. Right after the lock the place is the empty file. Once
    the drain's removal has finished, nothing is at the place, and `heldTemp` still has its name.
  - With the old guard (L1 applied, log look-01) the result was `other->file` in 20 of 20 rounds. That is the M1 fault:
    the folder is still there at the lock, but the empty file is there at the end.
  - So the mend trades one fault for another for a folder in place. This is L-1.
- **A3. A set-aside folder, and a lock just after the drain's removal started.**
  - The folder is gone at the lock. It is gone after the drain. `held()` is `[]`. `activeTemp.delete` of the name ran
    exactly once. Nothing was unhandled.
  - The probe's one failed assertion was my own mistake: the `heldTemp.delete` spy was set after the job's end step had
    already run.
  - The mend holds here.
- **A4. A lock after settle.** I put another folder at the name after the drain had ended, then locked. The other folder
  was left untouched, and nothing was thrown. A lock after settle does nothing.
- **B1. A folder in place, and a lock while a retry's own final `fsp.rm` (inside `shredPath`) is under way.**
  - Nothing was at the place afterwards, with the name held, in 10 of 10 rounds. This happened at f0df1f7 and also with
    the old guard (look-01).
  - This is the case from before the fix round (L-2). The design's B7 says that the try in flight "meets ENOENT at its
    next `folderStill` or at its top". It misses the walk's final `fsp.rm`, which has no identity check.
- **Finish twice or never.** `settle` clears `finish` and is guarded by `settled`, and `endAtLock` returns on `settled`.
  - A3 and R6c show one run of the end step.
  - My mutation L2 removes `endAtLock`'s guard altogether. It survives, and it is equivalent: `settle` is idempotent,
    and the identity check stops the `rmSync`.
- **Identity.**
  - `endAtLock` still checks it before its `rmSync` (O1 and I1).
  - When a lock settles a folder in place during a close, the close's `removeBounded` finds the empty file, which has
    another identity, and does nothing more.
- **(4) The I1 to I6 tests without a fixed wait.**
  - I1, I2b, I4, M1 and M5 wait for nothing. M5 and R6c race `shredded` against 50 ms, but it has already resolved.
  - I2a, I3, I6, R8c and R8a wait with `settleWithin` on a condition.
  - I5 has a fixed wait of all the delays plus 200 ms. It is used only for its "nothing tried after" check, which is
    right for a negative check. Its first wait is a race (L-4).
- **(5) M3.** No product default changed.
- **The closed branch of `leaveAside`.** When a failure comes after the close has begun, the entry goes straight to
  `endAtClose`, with no lock listener. A lock during that removal does nothing synchronously. I read this; I did not
  probe it. The window is the bounded removal, which starts at once. This is Q5's designed path, and it is only noted.

## Findings

**L-1. Important (a mend opens a new fault). Needs product code.**
- **What is wrong.** A folder is left in place (its rename is refused), and the close's drain has begun its
  `removeBounded`.
  - A lock then runs `endAtLock`. It runs `rmSync` and then `settle`, which puts the empty file back.
  - The drain's `fsp.rm`, already started, then looks at the path again. Node's rimraf runs an `lstat` after it starts,
    and finds the empty file. It unlinks it.
  - The place then holds nothing, while `heldTemp` keeps the name. A worker that has not stopped (the tail path) can
    then run `mkdir -p` and write its plain output under `.tmp` after the lock has answered. This is what the empty
    file exists to prevent.
  - At 2f9b255 the same sequence ended with the empty file in place.
- **Evidence.** Probe A2: `file->nothing` in 20 of 20 rounds at f0df1f7, and `other->file` with the old guard (logs
  look-probe-1 and look-01).
- **Reach.** It is reached only through M1's window, which needs a lock during a close. The first review found no app
  sequence that does this. It also needs a folder in place (the rename refused, mostly on Windows).
- **What a fix would have to do.** After the close's removal has ended, an entry in place that a lock has settled, and
  whose name is still held (`heldTemp.has`), gets its empty file back (`placeHolder`, `wx`). For example, in
  `endAtClose` after `removeBounded`, even when `settle` then does nothing. This is outside the bound of M1's ruling,
  which allowed only `endAtLock`'s guard. The coordinator has to rule on it.

**L-2. Important (from 2f9b255, not from the fix round). Needs product code.**
- **What is wrong.** A folder is in place, and a retry is in flight and has reached `shredPath`'s final
  `fsp.rm(path, { recursive: true, force: true })`, which has no identity check.
  - A lock then removes what is left and puts the empty file back.
  - The `rm` that is under way then unlinks the empty file. The place holds nothing while its name is held.
  - Unlike L-1, this needs no close. An encrypted project locked while a retry of a folder in place is in flight is
    enough. The window is short: it is the removal of a folder whose files are already overwritten and gone.
- **Evidence.** Probe B1: 10 of 10 rounds, at f0df1f7 and with the old guard.
- **What a fix would have to do.** It is the same mend as L-1. When a try's continuation finds the entry `over`, and the
  entry is in place with its name still held, it puts the empty file back (`placeHolder`, `wx`).
  - In `tryAgain` that is after `await shredPath` and after `giveUp`'s removal.
  - Or `settle` could leave the empty file to be put back by whichever removal ends last.

**L-3. Important (a guard has no test). Tests only.**
- **What is wrong.** No committed test locks a folder in place.
  - My mutation L7 moves `settle(e)` before the `rmSync` in `endAtLock`. Then the empty file cannot be written while
    the folder is still there, and the folder is then removed: nothing is at the place after the lock.
  - L7 survives the unit file (look-17) and the E file (look-25). In the E file, I5 failed in that run, but only through
    its race (L-4).
  - Probe A1 catches L7 (look-18).
  - `fr834-review-fix.test.ts` does not reach the owner.
- **What a fix would have to do.** A test like A1: a folder in place, a lock while the timer waits, and then the place
  is the empty file and its name is held. With L-1 and L-2 mended, A2 and B1 become its tests too.

**L-4. Minor (a test that can fail for the wrong reason). Tests only.**
- **What is wrong.** I5 waits for `tries() >= 1`, an empty `held()` and the folder gone. Then it asserts
  `activeTemp.has(aside) === false`.
  - On the closed branch the entry never enters `leftAside`, so `held()` is `[]` all along.
  - The folder disappears when the removal's `rmdir` completes, which can be before `endAtClose`'s `settle` has run. So
    the wait can end before the name is let go.
- **Evidence.** I5 failed at `:1423` (`activeTemp.has`) in two runs under mutations that do not touch its path: O6
  (look-22) and L7 (look-25). It passed in the three plain runs.
- **What a fix would have to do.** Add `!activeTemp.has(aside[0])` to the wait condition.

**L-5. Minor (timing). Tests only.**
- **What is wrong.** The new E tests wait `NEXT_TRY_MS` (2 s) for a try that is due at 1 s. The margin is under one
  second of their own wait bound.
- **Evidence.**
  - Under O5 (look-20), I6 took 27.8 s and failed at `held()` not `[]` (`:1451`), a line O5 does not touch. Run again
    (look-21), it failed at its right line (`:1453`).
  - In plain run 3, the older FR-834 test "3. a worker that never answers" failed its speed bound (5186 ms against
    3800 ms) under load. Run again alone, it passed (look-E-run3-test3-again).
- **What a fix would have to do.** Wait longer for the next try (for example the first delay plus 3 s). The machine was
  shared with other agents during these runs.

**L-6. Minor. Tests only, optional.**
- **What is wrong.** I4 pins only a sub-folder swapped for a symbolic link, which `isDirectory()` already refuses.
  - My mutation L8 drops the identity half of `folderStill`, keeping only `isDirectory`. It survives the unit file
    (look-15).
  - It is caught by FR-851's NF14 and NF15 (look-16), which walk without `carryOn`.
  - A sub-folder swapped for another real folder during a `carryOn` walk has no test in this branch.

## Mutation table

Each mutation was run with one test file and then undone. The logs are named `FR837R892-look-<n>.log`.

| n | Mutation | File run | Caught | By |
|---|---|---|---|---|
| 01 | L1: `endAtLock` guard back to `e.over` | probe | (probe) | A2/A3 show the old behaviour |
| 02 | L1 | unit | yes | M1 |
| 03 | O1: `endAtLock` without identity | unit | yes | I1 |
| 04 | O2: `removeBounded` without identity | unit | yes | I2a, I2b |
| 05 | O12: `carryOn` walks on past a swapped folder | unit | yes | I4 |
| 06 | O13: deviation 4 undone | unit | yes | M5 |
| 07 | F8: `settle` not idempotent | unit | no | equivalent, accepted |
| 08 | M9: no `over` check after the failed try | unit | no | equivalent, accepted |
| 09 | F10b: no `closed()` check in `tryAgain` | unit | no | equivalent, accepted |
| 10 | M4: finish handed over also when not in place | unit | yes | R6c |
| 11 | L2: `endAtLock` with no settled guard | unit | no | equivalent (settle idempotent, identity checked) |
| 12 | L3: `endAtLock` without `settle` | unit | yes | R6b and others |
| 13 | L4: `endAtLock` removes asynchronously | unit | yes | R6b, M1 |
| 14 | L6: `removeBounded` checks existence only | unit | yes | I2a, I2b |
| 15 | L8: `folderStill` without identity | unit | **no** | L-6 |
| 16 | L8 | fr851 | yes | NF14, NF15 |
| 17 | L7: `settle` before `rmSync` in `endAtLock` | unit | **no** | L-3 |
| 18 | L7 | probe | yes | A1 |
| 19 | O3: `moveOut` without identity | E | yes | I3 |
| 20 | O5: `settle` without the empty file | E | yes | I6 (by timing, see L-5) |
| 21 | O5, run again | E | yes | I6 at its right line |
| 22 | O6: no `moveOut` in `tryAgain` | E | yes | R8c (I5 also failed, L-4) |
| 23 | O10: `closed: () => false` | E | yes | I5 (5 tries, not 1) |
| 24 | L5: `moveOut` checks existence only | E | yes | I3 |
| 25 | L7 | E | **no** | (I5 failed only through L-4) |

- **The first review's uncaught mutations.** O1, O2, O3, O5, O6, O10, O12 and O13 are all caught now. F8, M9 and F10b
  survive, as the rulings accepted.
- **My own mutations.** L1 to L8. L2 is equivalent. **L7 and L8 are not caught** by the branch's committed tests.

## Runs at f0df1f7 (each file alone, in the foreground, at nice 10)

| File | Result | Slowest test |
|---|---|---|
| `fr834-destroy-ends-jobs.test.ts`, run 1 | 38 of 38, 62.4 s | "13. a job held in its finish step", 4093 ms |
| `fr834-destroy-ends-jobs.test.ts`, run 2 | 38 of 38, 64.1 s | "13.", 4104 ms |
| `fr834-destroy-ends-jobs.test.ts`, run 3 | 37 of 38, 84.6 s | "4a.", 16428 ms |
| `fr834-destroy-ends-jobs.test.ts`, test 3 alone (re-run) | 1 of 1 | 3.99 s |
| `fr834-review-fix.test.ts` | 26 of 26, 79.9 s | W2, 11492 ms |
| `destroy-jobs-retry.test.ts` | 18 of 18, 6.6 s | M1, 1322 ms |

- **Run 3's failure.** "3. a worker that never answers" failed its own speed assertion (5186 against 3800). It passed
  when run alone. It is an older FR-834 test that this branch did not change.
- **Time-outs.** No E test has a time-out of its own, so the package's 30 s applies. No test came within a second of it.
  The largest was 16.4 s ("4a." in run 3).
- **The FR-837 E tests.** They took about 3.0 to 3.8 s each. R6 was the slowest of them, at 3753 to 4042 ms. Their own
  wait for the next try (2 s for a try due at 1 s) leaves less than a second (L-5).
- **I5 and I6.** No FR-837 E test failed in the three plain runs. I5 failed twice and I6 once in mutation runs that do
  not touch them (L-4, L-5).

## Questions for the coordinator

**QA. L-1 and L-2: the empty file a lock puts back is deleted by a removal already under way.**
- (a) Mend it in this branch, with one product commit outside M1's bound. A continuation or a close that finds an entry
  in place already settled, with its name still held, puts the empty file back (`placeHolder`, `wx`). The probes A2
  and B1 become its tests, and A1 becomes L-3's test.
- (b) List it under FR-837 (and FR-828's lock window), and keep M1 as it is.
- (c) Take M1 out again. This closes L-1 only; L-2 stays.

Recommended: (a). It is the case the empty file exists for. The mend is a few lines in `destroy-jobs.ts`.

**QB. L-3, L-4, L-5 (tests only).**
- (a) The fixer adds the lock-in-place test (A1), I5's extra wait condition, and a longer next-try wait in the E file,
  in one tests-only commit.
- (b) Only I5's wait, now. List the rest.

Recommended: (a).

**QC. L-6.**
- (a) A unit test in which a sub-folder is swapped for another real folder during a `carryOn` walk.
- (b) Leave it, since FR-851's tests pin `folderStill`'s identity.

Recommended: (b).

**QD. Severity of L-1 and L-2.** I have called them Important, because neither is shown reached by the app in a
reachable sequence. Their consequence, a worker's plain output under `.tmp` after a lock has answered, is of the
Critical kind.
- (a) Keep Important.
- (b) Raise to Critical.

Recommended: (a), with the mend in this branch as in QA (a).
