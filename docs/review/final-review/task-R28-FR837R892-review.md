# Round 28, Part 3: review of FR-837 (Ruling R892) on `fr-837-overwrite-retry`

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/kg-22`, head 2f9b255, base 4a42077. I changed no file that is
still changed: every mutation was undone with `git checkout --`, and the one probe file was removed by its exact name.
At the end `git status --short` was empty and the head was still 2f9b255. Logs are in
`/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r28full/`, all named
`FR837R892-rev-*`. The mutation helper I used is `FR837R892-rev-mut.py` in the same folder.

**Verdict: READY WITH FIXES.**

The product code follows the design's section C step by step, and the rulings of Part 3. I found nothing that reaches
one of the things that must never happen through the app as it is. Six guards have no test (each mutation survives),
and that has to be fixed in the tests before the join. One engine-level gap is proven by a probe: a lock that comes
after the library's close has begun removes nothing. It is Minor because I could not show the app reaching it, and it is
put to the coordinator as Q1.

## Step 1. The change against the design and the rulings

Section C, point by point (all in `packages/library/src/`):

- `fs/shred.ts` `shredPath(path, expect?, { carryOn })`: as designed. Without `carryOn` the walk is the same as before:
  the old line runs with `continue`, `failed` stays false, and the ENOENT branch returns as before. With `carryOn`:
  ENOENT throws `first` or returns, any other `folderStill` error is thrown at once, a child's failure is kept and the
  walk goes on, `first` is thrown after the loop, and the folder stays. The comment names the option and its caller.
- `destroy-jobs.ts`:
  - `Ends`, `beginDestruction(root, projectId, ends?)`, `asideId`, and `idOf` (never throws) are as designed.
    `setAside` and `endJobsOn` take the identity at the moment of the set-aside.
  - `destroyAside`: the steps are in the designed order, with `finishJob` as a function. The failure is thrown again,
    so `:508` still fails the destruction and `:509` and `:527` still swallow it.
  - `leaveAside` runs in the designed order: `moveOut`, the aborted check, the closed check, set, listener,
    `watchClose`, `schedule`.
  - `moveOut`, `schedule` (`unref`), `tryAgain` (the identity is decided by `idOf`, never by the error's kind),
    `giveUp`, `endAtLock` (synchronous, each step in its own try), `endAtClose` (never rejects), `drainRoot` and
    `settle` (idempotent) are as designed.
  - The delays are `[2_000, 10_000, 60_000, 300_000]` (Q1), and the end is a plain removal, identity checked and
    bounded (Q2).
  - Every test seam is inert outside NODE_ENV "test". That includes the added `retrySeams.rm`.
- `retention.ts` `ownerEnds`: as designed. It has `lockStopOf` in a try, `closed: isClosed(lib)`, one drain per library
  through a `WeakSet` with `holdsTurn: () => false`, and `boundMs: LOCK_CANCEL_BOUND_MS`.
- `worker-client.ts`: `life.destroyed` is set in `onAfter`. In the `leftInPlace` branch the job is offered again after
  `releasePlace` when the destruction failed. The tail branch and the success paths are not touched (Q4).
- No sentence a person sees was added (Q3). There is no schema migration and no Python change. The owner makes no
  library change (R26 is not concerned).

The builder's deviations:

1. The inert seam stub before the product code: harmless. It made the first failure an assertion.
2. `retrySeams.rm`: harmless. It is inert outside tests, and R7c needs it.
3. The E delays `[250, 50, 50, 50]`: harmless. The E tests still depend on timing (see M3).
4. `destroyAside` step 4 runs the success branch when nothing is at the path. This is better than the design, which
   would keep a set-aside name in `activeTemp`. It has no test (mutation O13 survives: Minor M5).
5. and 6. The held-before preconditions, and R4b's replacement inside the try: both are good, and both make the tests
   able to fail.
7. R6c does not assert "finish is called exactly once". The idempotence of `settle` therefore has no test (F8
   survives). Minor M4: the mutation is nearly equivalent, because `finish` is cleared after its first call and every
   path checks `over` first.
8. R8a's "an empty file or gone" is acceptable, but the assertion is a race (Minor M2).
9. to 14.: shown harmless. On 12: G2's `txn` is read from the marker, and `new Set(markers).size` is 1, so the value is
   that change's own transaction.

Section E, test by test:

- R1 to R11, S13, S14 and G1 to G3 are all present. Each makes the design's assertion, apart from R6c (point 7 above)
  and R8a (point 8 above).
- G1 catches its mutation only through `RecoveryPendingError` (the test's own `failUndo`), not by an assertion. P4 in
  the same file does catch it by an assertion (log rev-F19). The builder's M3b showed G1's own assertion failing with
  that line removed. I accept this; it is noted only.

## Step 3. Attacks

- (a) The person's own files, or what the owner was not handed:
  - Every removal and every rename by the owner is checked against `e.id` first (`moveOut`, `tryAgain`,
    `removeBounded`, `endAtLock`).
  - `shredPath` is given `e.id`. `rm` does not follow links.
  - Three of these checks have no test (I1, I2, I3).
  - One pre-existing path is put to the coordinator as Q2. A folder in place whose top was swapped is settled as "not
    ours". `settle` then runs `finish`, and the worker client's `releasePlace(tmp)` removes plainly whatever is at
    `worker-<id>`. I could not build a probe for it without the whole worker stand-in, so it is a question, not a
    finding.
- (b) A plain copy after a lock:
  - A lock while a timer waits, while a try is in flight, or before the failure: each is removed synchronously. R6,
    R6b and R6c show it, and I read the code to confirm.
  - A lock that comes after the library's close has begun: **not removed** (probe 1, M1).
  - A lock before the first try of a job still running after a failed destruction: readable until `j.done`. This is
    FR-828's window under Part 3 Q7 (Q3).
- (c) A name held for the life of the process:
  - Every path ends in `settle`, after at most 372 s or at the lock or the close.
  - The B5 window is closed: `isClosed` is true as soon as `close()` is called (`library.ts:497`), and the drains are
    taken at the same moment.
  - The wiring of `closed()` in `retention.ts` has no test (I5).
- (d) Waiting on the retries:
  - The destruction awaits only the first try.
  - The close's drain is bounded twice. The timers are `unref`'d.
  - `WorkerClient.close` does not wait for a tail that waits on a deferred `shredded`, because that tail is not yet in
    `tails`.
  - Nothing else found.
- (e) A LIVE transcription left pending:
  - In place after a failed destruction, the job is offered again after the release (R11).
  - When the destruction failed at `:508` and `moveOut` worked at the hand-over, `life.destroyed` is still undefined at
    the release. The told step's own offer then finds the place free. I traced this order; it works.
  - Nothing else found.
- (f) A timer that keeps the process alive: the retry timers are `unref`'d (R9). The `within` timers last at most
  `boundMs` and are cleared when the work settles.
- (g) Governed changes, certificates, audit: untouched. G1 to G3 pin them, and F19 to F21 are caught.

## Findings

**I1. Important. `endAtLock`'s identity check has no test.**
- Code: `destroy-jobs.ts:620`, `if (sameId(idOf(e.path), e.id)) rmSync(...)`.
- Mutation O1 drops the check, and all 12 tests of `destroy-jobs-retry.test.ts` pass (log rev-O1).
- Without the check, a lock removes recursively whatever is at the set-aside name.
- Fix (tests only): a unit test in which the top is swapped under the name while the timer waits, then the stop is
  aborted. The new folder and its linked file must be untouched.

**I2. Important. `removeBounded`'s identity check has no test.**
- Code: `destroy-jobs.ts:602`. It is used by `giveUp` and by `endAtClose`.
- Mutation O2 drops it, and all tests pass (log rev-O2). R4 never reaches `giveUp` or the close.
- Fix (tests only): the top swapped after the last try's failure, from inside `failFor` on the fifth call, and the same
  for a close's drain. The new folder must be untouched and the name freed.

**I3. Important. `moveOut`'s identity check has no test.**
- Code: `destroy-jobs.ts:530`.
- Mutation O3 drops it, and the 34 E tests pass (log rev-O3).
- Without the check, something that is not the folder is renamed to a set-aside name. A later sweep then overwrites
  every file in it (`removeStaleEntry`).
- Fix (tests only): an E test in place (`renameFails` at the hand-over) in which `worker-<id>` is replaced by another
  folder before the next try. That folder must keep its name and its bytes.

**I4. Important. `shredPath` with `carryOn` throwing at once on a swapped folder has no test.**
- Code: `fs/shred.ts:139` (`throw err` for an error other than ENOENT). This is the design's step 1: "a swapped folder is
  never walked on".
- Mutation O12 makes that error carry on under `carryOn`, and all tests pass (log rev-O12).
- Fix (tests only): a unit test of `shredPath(dir, id, { carryOn: true })` in which a sub-folder is swapped for a link
  to an outside folder during the walk (from `failFor`). The outside folder's files must be untouched.

**I5. Important. The wiring of `closed()` in `retention.ts` has no test.**
- Code: `retention.ts`, `ownerEnds`: `closed: () => isClosed(lib)`. The B5 mend rests on it.
- Mutation O10 (`closed: () => false`): all 34 E tests pass (log rev-O10). R7b tests only `destroy-jobs` with a fake
  `closed`.
- With the mutation, a failure after `close()` was called is retried for up to 372 s after the library's lock was
  released, outside any drain.
- Fix (tests only): an E test with the first try held until `kit.lib.close()` has been called. Then the folder is gone
  within the bound, `held()` is `[]`, and `failFor` does not grow.

**I6. Important. The empty file `settle` puts back in place has no test.**
- Code: `destroy-jobs.ts:670`, `if (e.inPlace) placeHolder(e.path)`.
- Mutation O5 removes it, and the 34 E tests pass (log rev-O5).
- The empty file is what makes a late `mkdir -p` of a worker that has not stopped fail. This matters on the tail path,
  where the place is held after `shredded`.
- Fix (tests only): in R8a, or a unit test with a queue folder in place, assert that the place is an empty file in the
  moment between `settle` and the release, or on the tail path.

**M1. Minor (proven at engine level; the app path is not shown). A lock after the close has begun removes nothing.**
- `endAtClose` sets `over` first and then waits (`within(inFlight)`, then an asynchronous `rm`). `endAtLock` returns at
  once on `over`.
- Probe `zz-probe-FR837R892-1.test.ts` (log rev-probe-1, file removed afterwards): the drain is started, then the stop is
  aborted. `existsSync(aside)` is still true right after the abort. The control test, a lock alone, removes it.
- The window is as long as a try in flight (at most `boundMs`), or the `rm`.
- In the app, a close clears the keys with `ring.clear()` and not through `lockProject`. The folder-gone path locks
  before it closes. So I found no app sequence that reaches it.
- Fix (product): `endAtLock` acts on `!e.settled` instead of `!e.over`: a synchronous `rmSync` when the identity holds,
  then `settle`. Its test is the probe turned round. See Q1.

**M2. Minor. R8a's check of the place is a race.**
- Code: `fr834-destroy-ends-jobs.test.ts:1243`. It runs as soon as the links read zeros, but `shredPath` removes the
  folder, and `settle` puts the empty file back, a few milliseconds after the last overwrite.
- Mutation O6 removes `moveOut` from `tryAgain`. In R8a the rename always fails, so this changes nothing there (the
  trace log rev-probe-R8a-trace shows `moveOut failed` at the hand-over and at the try).
- Yet R8a failed at `:1243` in 2 of 2 full-file runs and in 1 of 3 runs alone (logs rev-O6, rev-O6b, rev-O6-alone-1..3).
  On the unchanged code R8a passed 5 of 5 alone and 2 of 2 in full runs.
- Fix (tests only): wait until `held()` is `[]` or the place is no longer a folder before the `stat`.

**M3. Minor. The E tests depend on time.**
- R1, R6, R7, R8a and R8b look at the state "right after `destroyRaw`" inside a 250 ms first delay, with 1 s and 2 s
  bounds.
- They passed in every run here (the full E file 3 times, R8a alone 5 times), but they are sensitive to load.
- Fix (tests only): a larger first delay (for example 1 s) for the E file.

**M4. Minor. Mutations that survive as equivalent or nearly so.**
- F8 (`settle` not idempotent): log rev-F8.
- M9 (no `over` check after the failed try): log rev-M9. The builder's account of M9 is not exact: `schedule` itself
  returns on `over`, so no timer is made.
- F10b (no `closed()` check in `tryAgain`): log rev-F10b.
- I found no observable difference for any of them. With F8, the only effect is that a lock during `giveUp`'s removal
  can put a second, unheld empty file at `worker-<id>`, which the sweep removes.
- Fix: none needed. Or (tests only) build R6c's design assertion with a seam on `finish`.

**M5. Minor. Deviation 4 has no test.**
- Mutation O13 (`finishJob()` alone when nothing is at the set-aside path) passes the review-fix file (log rev-O13).
- Harm is small: the name is held, but nothing is at it.
- Fix (tests only): a unit test in which the set-aside folder is removed before the first try. The name must be out of
  `activeTemp`.

**M6. Minor. `lockStopOf` now makes a stop controller for a plain project at each destruction.**
- `lockProject` never deletes it for a plain project, so it stays in memory for the process.
- It is harmless: `repo/lock-pending.test.ts` still passes, 3 of 3 (log rev-final-repo_lock-pending).
- Noted only.

## Mutation table

Logs are named `FR837R892-rev-<id>.log`. Each mutation was undone after its run.

| Id | Mutation | Caught | By |
|---|---|---|---|
| F1a | `carryOn` dropped in `destroyAside` | yes | R2 |
| F1b | `carryOn` ignored in `shredPath` | yes | R2, R5 |
| F2 | name freed on failure | yes | R3 |
| F3 | `idOf`/`expect` dropped in `tryAgain` and `removeBounded` | yes | R4 |
| F4 | `tryAgain` classifies by `NotTheCheckedFile` | yes | R4b |
| F5a | `giveUp` removed (settle only) | yes | R5 |
| F5b | cap one lower | yes | R5 (4 not 5) |
| F5c | cap one higher | yes | R5 (6 not 5) |
| F6 | no lock listener | yes | R6 (E) |
| F7 | no `.aborted` check | yes | R6b (and later tests through leftovers) |
| F8 | `settle` not idempotent | **no** | (M4, nearly equivalent) |
| F9 | no drain | yes | R7 (E) |
| F10a | no `closed()` check in `leaveAside` | yes | R7b |
| F10b | no `closed()` check in `tryAgain` | **no** | (M4, nearly equivalent) |
| F11 | no `within` on the drain's removal | yes | R7c |
| F12 | `finish` at once in place | yes | R8a |
| F13 | no `moveOut` at the hand-over | yes | R8b |
| F14 | no `unref` | yes | R9 |
| F15 | swallow instead of rethrow | yes | R10 |
| F16 | no offer in worker-client | yes | R11 |
| F17 | success branch's `activeTemp.delete` removed | yes | S13 |
| F18 | `within` removed at the telling | yes | S14 (both) |
| F19 | stale check moved after `writeSourceFile` | yes | G1 (by `RecoveryPendingError`), P4 (assertion) |
| F20a | `certificateSha256` changed | yes | G2 |
| F20b | `changes` changed | yes | G2 |
| F20c | `txn` changed | yes | G2 |
| F21a | `:181` filtering every proxy | yes | G3 |
| F21b | `:185` keeping an empty array | yes | G3 |
| M9 | no `over` check after the failed try | **no** | (M4, equivalent) |
| O1 | `endAtLock` without its identity check | **no** | I1 |
| O2 | `removeBounded` without its identity check | **no** | I2 |
| O3 | `moveOut` without its identity check | **no** | I3 |
| O4 | `moveOut` without `activeTemp.add` | yes | R8b |
| O5 | `settle` without the empty file in place | **no** | I6 |
| O6 | no `moveOut` in `tryAgain` | only by the race of M2 | (no test with a rename failing at the hand-over and working later) |
| O9 | `retention.ts` without `lockStop` | yes | R6 (E) |
| O10 | `retention.ts` `closed: () => false` | **no** | I5 |
| O12 | `shredPath` `carryOn` walking on past a swapped folder | **no** | I4 |
| O13 | deviation 4 undone | **no** | M5 |

## Step 5. Runs at the head (each file alone, foreground, nice 10, no test timed out)

| File | Result | Slowest test |
|---|---|---|
| `destroy-jobs-retry.test.ts` | 12 of 12, 2.6 s | R5, 495 ms |
| `fr834-destroy-ends-jobs.test.ts` | 34 of 34, 45 s (three full runs) | "13. a job held in its finish step", 4135 ms |
| `fr834-review-fix.test.ts` | 26 of 26, 64.5 s | P7, 7089 ms |
| `retention-plan-review.test.ts` | 5 of 5, 3.3 s | "three sources, the third made stale" (G1), 322 ms |
| `retention-plan-stale.test.ts` | 14 of 14, 5.3 s | "the backups are read again on the next attempt", 360 ms |
| `retention.test.ts` | 24 of 24, 5.4 s | none named over 300 ms (file 3.0 s) |
| `repo/lock-pending.test.ts` (added: `lockStops`) | 3 of 3, 1.8 s | none named over 300 ms |

Typecheck: `pnpm --filter @ao/library typecheck` exited 0 (log rev-typecheck).

Test hygiene:
- `leftAside` is module-wide. In the unit file every test's owner ends at its `afterEach` abort, so `held()` starts
  empty, but only when every test cleans up. Under mutations F7 and F11, leftovers of one test failed later tests.
- `S13` reads the process-wide `activeTemp` and so depends on what earlier tests in its file left. It passes at the
  head.
- No test depends on `readdir` order: R2 takes the first name the seam meets.

## Questions for the coordinator

**Q1. A lock after the library's close has begun (M1).**
- (a) Mend it in this branch: `endAtLock` acts while the entry is not settled, even when a close has made it "over". This
  is a small product change in `destroy-jobs.ts`, with the probe as its test.
- (b) List it under FR-837 for later.

Recommended: (a). It is three lines, and it closes the only place where a lock that has answered can leave the owner's
folder plain.

**Q2. A folder in place whose top was swapped ("not ours").**
`settle` runs `finish`, and the worker client's `releasePlace(tmp)` then removes plainly whatever is at `worker-<id>`.
This is pre-existing behaviour of `releasePlace`, and I did not prove that it can be reached.
- (a) Note it on the FR-837 entry.
- (b) Mend it: when the owner ends in place with "not ours", the job's end step does not remove what is at the place.

Recommended: (a).

**Q3. A lock between a failed destruction and the end of a job still running (before the first try).**
The set-aside folder is readable after the lock until the job ends and its first try runs.
- (a) Confirm it as FR-828's window (Part 3 Q7, Part 0), designed in the next round.
- (b) Register the owner's lock listener at the set-aside now.

Recommended: (a), as ruled.

**Q4. The six guards without a test (I1 to I6).**
- (a) The builder adds the six tests in this branch, in a commit of their own, each seen to fail under its mutation.
- (b) List them.

Recommended: (a). They are tests only, and three of them guard against touching what is not the owner's.
