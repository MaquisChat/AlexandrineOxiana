# Round 28, Part 3: FR-837 (Ruling R892) built on `fr-837-overwrite-retry` — the builder's report

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/kg-22`, branch `fr-837-overwrite-retry`, from 4a42077.
Head: 2f9b255. Not pushed. `git status --short` is empty.

Commits (each ends with the session's two trailers):

1. 693586d: the pin tests FR-834 S13 and FR-832's three test gaps (G1, G2, G3).
2. a43d5f8: `shredPath` can carry on past a child that fails (`carryOn`).
3. 2f9b255: the owner of a set-aside folder whose overwrite failed (destroy-jobs.ts, retention.ts, worker-client.ts),
   with the unit file `destroy-jobs-retry.test.ts` and the end-to-end tests in `fr834-destroy-ends-jobs.test.ts`.

Logs are in `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r28full/`,
all named `FR837R892-*.log`.

## Step 0

The worktree was clean and on `fr-837-overwrite-retry` at 4a42077. `df -h /home/user` showed 8.4 GB free. The offline
install exited 0.

## What changed (all under `packages/library/src/`)

- `fs/shred.ts`, `shredPath(path, expect?, opts?)`. It takes a new option `carryOn`. With it, a folder's walk goes on
  past a child that fails: every other child is overwritten and removed, then the first failure is thrown and the
  folder stays. A folder that is no longer the one walked still ends the walk at once (as before). A missing folder
  during the walk throws the first failure if there was one, else returns as before. Without the option nothing
  changes. The comment names the option and its one caller.
- `destroy-jobs.ts`:
  - A new `Ends` type: the lock stop, `closed()`, `watchClose(drain)` and `boundMs`. `Destruction` gains `ends`, and
    `beginDestruction(root, projectId, ends?)` keeps it.
  - `RunningJob` gains `asideId`. `JobHandle.setAside` and `endJobsOn` take the identity of what was set aside, at the
    moment it was set aside.
  - `destroyAside` now calls `shredPath(aside, id, { carryOn: true })`. On success it does what it did before. On
    failure it hands the folder to its owner (`leaveAside`). A folder that was moved aside gets its job's end step at
    once. A folder left in place gets it only when the owner has moved it or ended. Then the failure is thrown again,
    so a failure before the change still fails the destruction, and the two existing catches after the change still
    swallow it.
  - The owner is new: `leftAside` (an in-memory map), `leaveAside`, `moveOut`, `schedule`, `tryAgain`, `giveUp`,
    `removeBounded`, `endAtLock`, `endAtClose`, `drainRoot` and `settle`. They follow the order of steps in the
    design's section C.
    - The tries come after 2, 10, 60 and 300 s (`RETRY_DELAYS_MS`, Ruling R928 Q1), on `unref`'d timers.
    - Before each try the folder's identity is checked. If what is there is not the folder (or nothing is there),
      nothing is touched and the name is let go. Every failure of the walk is tried again.
    - After the last try comes a plain removal: identity checked, bounded (Q2).
    - At the lock the folder is removed synchronously, inside the stop's abort listener.
    - At the close, and for a failure that comes after the close began (Q5), there is a bounded wait for a try in
      flight, then a bounded removal.
    - `settle` runs once. It lets the name go (a folder in place gets its empty file back) and runs the deferred end
      step.
  - New test seams, inert outside NODE_ENV "test": `retrySeams.delaysMs`, `retrySeams.rm` (the seam on the removal
    that R7c needs), `retrySeams.held()` and `retrySeams.timersRef()`.
  - `endDestruction`'s comment gains one sentence.
- `retention.ts`, `destroyRawLocked`. It passes `ownerEnds(repo, projectId)`:
  - the lock stop is `repo.lockStopOf(projectId)`, inside a try;
  - `closed` is `isClosed(lib)`;
  - `watchClose` registers one `onClose` drain per library (a `WeakSet`), with `holdsTurn: () => false`;
  - `boundMs` is `LOCK_CANCEL_BOUND_MS`.
- `worker-client.ts`, `run` and `runClaimed` (attack B11, Q4). `life` gains `destroyed`, which `onAfter` sets. In the
  `leftInPlace` branch the release becomes "release the place, then offer the project's jobs again when the
  destruction failed". The tail branch and the success paths are untouched.

No sentence a person sees was added or changed. There is no schema migration and no Python change. The owner makes no
library change: it only writes zeros into its own folder under `.tmp` and removes it (B17, R26).

## The tests, and what each one pins

The new unit file is `destroy-jobs-retry.test.ts` (F): 12 tests.

| Test | What it pins | Before the mend |
|---|---|---|
| R2 | The walk carries on past one file. The other two files read zeros and are gone, and the refused file stays. | fails (b.txt not overwritten) |
| R3 | The name is held while the owner tries. `isStaleWorkDir` is false, and a sweep stand-in leaves the folder and the refused file's bytes. | fails |
| R4 | The top folder is swapped in under the name. The new folder and its file are untouched, and the name is let go. | fails (no owner) |
| R4b | A child is replaced during a try: the try meets another file (`NotTheCheckedFile`). It is tried again, and the new file reads zeros. | fails |
| R5 | A file that can never be overwritten: exactly 5 calls of `failFor` for it, then a plain removal. The others read zeros, the refused file keeps its bytes, and the name is let go. | fails |
| R6b | The lock stop is already aborted at the failure, so the folder is removed at once. | fails |
| R6c | A lock while a try is in flight: no timer is left, there is no further try, the folder is gone, the end step has run. | fails |
| R7b | `closed()` is true from the start, so the folder is removed at once and the name is let go. | fails |
| R7c | The drain's removal hangs. The drain still resolves within B + 500 ms, and the name is let go. | fails (no drain) |
| R9 | With the real delays, `endDestruction` returns in under 1 s and `timersRef()` is `[false]`. | fails |
| S14 (2 cases) | A left job whose `onAfter` never settles: `endDestruction(d, true/false, 200)` returns within 500 ms. | pin, passes |

The end-to-end tests (E) are 7 new tests added to `fr834-destroy-ends-jobs.test.ts`. That file now wraps `renameSync`
as `fr834-review-fix.test.ts` already did; it passes through unless a test sets the hook.

| Test | What it pins | Before the mend |
|---|---|---|
| R1 | The overwrite fails after a change that went through. `destroyRaw` returns its certificate. The folder is held and its name is in `activeTemp`. Within 1 s both links read zeros, the folder is gone, the name is freed and `held()` is `[]`. | fails |
| R6 | Encrypted project, locked while the owner waits. With no await before the check, the folder is gone once `lockProject` has returned. Nothing plain is left (the input and output marks). There is no try after. | fails |
| R7 | `kit.lib.close()` takes under B + 1000 ms, the folder is gone, and there is no try after. | fails |
| R8a | The folder is in place and its rename keeps failing. At the return the place is still held and the refused file is still plain (`releasePlace` did not remove it). After the next try the links read zeros. | fails |
| R8b | The folder is in place and can be moved at the hand-over. At the return the place is an empty file or gone, and a set-aside name holds the folder and is in use. After the next try the links read zeros. | fails |
| R10 | The overwrite fails before the change. `destroyRaw` rejects, nothing is destroyed and there is no destroy entry. Within 1 s the links read zeros. | fails |
| R11 | The folder is in place after a FAILED destruction. Once the owner is done, the stand-in worker gets a second job for the same id within 2 s, and `cancelAsks` stays 1. | passes before the mend (see deviations) |

The pins in the existing files:

- **S13**, `fr834-review-fix.test.ts`, new test. After a successful destruction that moved a job's folder aside, no
  set-aside name stays in `activeTemp`, and `isStaleWorkDir(asideName)` is true. Pin, passes before the mend.
- **G1**, `retention-plan-review.test.ts`. `libraryState()` now also records the inode and `mtimeNs` of every file and
  folder. I checked the library lock's heartbeat: the kit's `setInterval` does nothing, so no entry's time moves on its
  own, and nothing is left out. The test's comment says so. There is no count of `runMutation` calls. The other users
  of `libraryState` (P4, P5) still pass. Pin, passes before the mend.
- **G2**, `retention-plan-stale.test.ts:420`. The audit entry is checked value by value: `op`, `certificate`,
  `certificateSha256` (computed from the certificate's text), `backupsToRemove`, `backupsUnreadable: []`,
  `destroyedAssets`, `txn` and `changes: 4`. The `txn` value is read from the transaction's marker in `.tmp` through
  the existing `seams.beforeMkdir`. The four changes are named in a comment and checked against the change log lines
  the destruction added. The test also checks `action`, `entity` and `actor`. Pin, passes before the mend.
- **G3**, `retention.test.ts`, new test. One source holds two originals A and B, each with a pending viewing copy.
  Destroying A leaves `[B's entry]`; destroying B leaves no `pendingProxies` key. Pin, passes before the mend.

The runs that failed before the mend:

- `FR837R892-01-F-before.log`: every F test failed with a TypeError, because the export was missing.
- `FR837R892-02-F-stub.log`: with only an inert seam stub added, the 10 R tests failed by assertion and S14 passed.
- `FR837R892-03` and `FR837R892-04-E-stub.log`: R1, R6, R7, R8a, R8b and R10 failed by assertion; R11 passed.
- `FR837R892-06-S13-before.log`, `07-G1-before`, `09-G2-before` and `10-G3-before`: the pins passed.

## Test results after the mend

Each file was run alone with the package's own time-outs. No test timed out.

| File | Result | Duration | Slowest test |
|---|---|---|---|
| destroy-jobs-retry.test.ts (new) | 12 of 12 | 2.2 s | R5, 496 ms |
| fr834-destroy-ends-jobs.test.ts | 34 of 34 | 45.2 s | 13 (finish step), 4124 ms; of the new ones R6, 3048 ms |
| fr834-review-fix.test.ts | 26 of 26 | 64.4 s | P7, 7079 ms |
| retention-plan-review.test.ts | 5 of 5 | 3.4 s | none named over 300 ms (file 854 ms) |
| retention-plan-stale.test.ts | 14 of 14 | 5.8 s | the certificate and audit entry test (G2), 335 ms |
| retention.test.ts | 24 of 24 | 6.0 s | "also destroys its media proxies…", 385 ms |

Other test files of the package that test a function I changed (found with grep on `shredPath`, the destroy-jobs
functions, `destroyRaw` and `new WorkerClient`). All passed:

| File | Tests | Duration |
|---|---|---|
| fr837-working-copies | 25 | 6.4 s |
| fs/fr851-overwrite-opens-what-was-checked | 21 | 4.0 s |
| retention-closing | 10 | 4.8 s |
| retention-confirm | 3 | 2.9 s |
| retention-old-copies | 41 | 14.5 s |
| retention-ocr-pending | 5 | 2.9 s |
| destruction-reading | 4 | 2.7 s |
| integrity-confirm | 5 | 3.1 s |
| export/retention-r147 | 37 | 16.7 s |
| export/retention-restore | 9 | 7.3 s |
| export/retention-check-unmade | 1 | 3.1 s |
| export/project-export-anchors-locked | 2 | 3.7 s |
| export/restore-lock-state | 15 | 7.8 s |
| export/restore-governed | 77 | 25.7 s |
| export/backup-r138 | 20 | 6.2 s |
| export/backup-manifest-d15 | 13 | 6.5 s |
| repo/damaged-project | 19, 1 skipped | 5.2 s |
| capture/fr837-capture-copies | 4 | 4.3 s |
| capture/fr848-raw-output | 21 | 12.9 s |
| import/zotero-web | 99 | 16.8 s |
| import/bulk/fr837-bulk-copies | 52 | 20.4 s |
| index/destroyed-text-overtaken | 10 | 15.7 s |
| index/destroyed-text-files | 14 | 36.9 s |
| index/destroyed-text | 26 | 30.7 s |
| fr825-worker-lock | 42 | 74.4 s |
| worker-client | 30, 2 skipped | 6.7 s |
| transcription-jobs | 15 | 4.3 s |

The logs are `FR837R892-A-*`, `-B-*` and `-C-*`.

The other files that construct a `WorkerClient` (captures, imports, export, the job journal) were not run. They reach
the changed worker-client lines only through a destruction, which they do not run.

Typecheck: `pnpm --filter @ao/library typecheck` exited 0 (`FR837R892-typecheck.log`). Nothing under `apps/` changed.

## Mutations (each alone, undone with `git checkout --` after the commits)

| Mutation | Caught by | How |
|---|---|---|
| The success branch's `activeTemp.delete` removed (S13) | S13 | assertion: `expected [ Array(1) ] to deeply equal []` (M1) |
| `within` removed at the telling of a left job, both paths (S14) | both S14 cases | assertion: `'still waiting'` (M2) |
| The stale check moved after `writeSourceFile` (G1) | G1 | see below (M3, M3b) |
| `certificateSha256` changed (G2) | G2 | assertion on `details` (M4) |
| `:181` filtering every proxy (G3) | G3 | assertion: `undefined` instead of `[B's entry]` (M5a) |
| `:185` keeping an empty array (G3) | G3 | assertion: the key `pendingProxies` is present (M5b) |
| `carryOn` dropped in `destroyAside` | R2 | assertion (M6) |
| `tryAgain` classifies by `NotTheCheckedFile` | R4b | assertion (M7) |
| No offer in worker-client | R11 | assertion: one worker job, not 2 (M8) |
| No `within` on the drain's removal | R7c | assertion: `'hung'` (M10) |
| No lock listener | R6 | assertion: the folder was still there at the lock (M11) |
| No `over` check after the await in `tryAgain` | **survived** (R6c passed) | see below (M9) |

G1 in detail. With the test as it is, the mutation fails it through the test's own `seams.failUndo = "trashed"`: a
`RecoveryPendingError`, not an assertion (M3). So I ran it a second time with that one line also removed, so that the
roll-back works and only the state comparison can catch the mutation (M3b). It fails by assertion. Every byte hash is
equal, and only the new inode and time fields differ: `source.json` has a new inode, and the folder times and `.tmp`'s
time changed. Comparing hashes alone would have passed.

The surviving mutation, M9. After a failed try, a new timer is scheduled even when a lock ended the owner during the
try. That timer fires later and does nothing, because `tryAgain` checks `over` first and `settle` runs only once. R6c
does not see it, because `timersRef()` lists only held entries and the entry has already left the map. Nothing more is
tried and nothing is touched, so in effect the mutation is equivalent: one unref'd timer is left that does nothing.

## STOP rules

None applied. Every step of the design behaved as the design says. In particular:

- the lock stop's abort runs the listener synchronously inside `lockProject` (R6);
- `close()` runs a drain registered after earlier drains (R7);
- `lstatSync` passes through the test's `node:fs` wrapper.

## Deviations from the design or the rulings, with reasons

1. **A seam stub came before the product code.** The first run of F failed with a TypeError (`retrySeams` was not
   exported), which is not an assertion. I then added an inert `retrySeams` stub, and the tests failed by assertion
   (log 02). The stub was replaced by the real seams in commit 3.
2. **One extra seam, `retrySeams.rm`.** It replaces the removal at the close and after the last try. The design asks
   for "a seam on the removal" in R7c but does not list it among its seams.
3. **The E tests use the delays [250, 50, 50, 50], not [50, 50, 50, 50].** In the end-to-end runs the destruction tells
   the job (a journal write) after the first try fails. A 50 ms first delay could let the retry run before the test
   looks at the state right after `destroyRaw` returns. F uses [50, 50, 50, 50] as the design says.
4. **`destroyAside` step 4.** When nothing is at the set-aside path, I run today's success branch (let the name go, or
   put the empty file back for a folder in place) and then the end step. The design says "run `finishJob()` and
   return". That would keep a set-aside name in `activeTemp` for the life of the process.
5. **Preconditions added to the F tests.** R4 and the other F tests assert, right after the failure, that `held()`
   holds the folder. Without this, R4 would pass on the old code: nothing touched the swapped folder there because
   nothing retried at all.
6. **R4b.** The child is replaced DURING the second try: inside the `failFor` seam, after the try's `lstat` and before
   its open. The try therefore meets another file (`NotTheCheckedFile("other")`). A replacement between tries is never
   met as `NotTheCheckedFile`, so it could not catch the design's mutation ("classifies by `NotTheCheckedFile`").
7. **R6c.** `failFor` is synchronous and cannot block on a promise. Instead, the lock stop is aborted from inside the
   seam during the second try, and that try then fails. The end step cannot be spied without one more seam, and a
   promise resolves only once. So R6c checks what can be seen: no timer, no further try, the folder gone, the name
   freed, the end step done (`h.shredded` resolved). Its "`over` after the await" mutation survived (see above).
8. **R8a.** "The place is an empty file" is asserted as "an empty file or gone". Right after the owner puts the empty
   file back, the job's end step releases the place (`releasePlace`) in the same moment. The test then waits until the
   place's name is released.
9. **R11 passes before the mend.** On the old code the place was released (plainly) before the re-offer, so the job
   did run again. The test guards the worker-client offer against the liveness regression the owner itself would
   bring (B11). Its mutation fails it. The seam that fails the change is set as the design says, but the destruction
   already fails at the overwrite before the change, so the seam is not reached.
10. **R6** also checks the output mark (`OUT_MARK`), not only the input mark.
11. **G1** changes `libraryState()` for every user in its file (P4 and P5 also pass with it).
12. **G2's `txn`** is "the id in that change's marker". The change log lines carry no transaction id; the marker in
    `.tmp`, the transaction's log, does.
13. **`settle`** takes no options. "Not ours" and "already" do the same as a plain settle in this design.
14. **The E file's new mock.** The E file now mocks `node:fs` (a pass-through `renameSync`), because R8a, R8b and R11
    need it and the design places them in that file.

## Not built

Nothing of the design's section C is left out. As ruled, the following are not designed here:

- the lock during the FIRST try (Q7; FR-828, Ruling R882);
- telling the person (Q3);
- the Windows half.

## Uncertain

1. **A possible second offer** (worker-client). When a folder is in place, a destruction fails, and the first try
   succeeds only after the job was told, the job is now offered once more at the release. That offer comes on top of
   the telling's own offer, which found the place still held. The second offer is the one that can run the job, and a
   duplicate offer is harmless (`resumePending` claims each record once). No test pins the count in that case.
2. **The timings in the E tests** (R1, R6, R7, R8a, R8b) rest on a 250 ms first delay and on bounds of 1 s and 2 s. Each
   passed on every run here, while other agents were running tests on the machine. None of them was run repeatedly.
3. **The `lockStopOf` call** now creates the project's stop controller at each destruction, also for a plain project
   (it never aborts). This is what imports and consent documents already do.
