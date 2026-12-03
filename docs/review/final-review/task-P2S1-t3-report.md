# Task P2S1-t3 — the scheduled run: report

Worktree `.claude/worktrees/p2-t3`, branch `p2s1-t3-run`. Base 2d10735. Head **611e849**. Nothing pushed. `git status --short` is empty.

This attempt carries on from an earlier one that was cut off. That attempt left a holder unit test, written against a module that did not exist yet, plus three small edits. I kept the three edits after checking each one (commit 0fed48e). I kept the test file, but corrected it in four places:
- Its POLICY_DENIED cases read the reason from a `reason` field on `RunEnd` that the plan does not declare. They now read it from the run's report.
- Its "cut by a lock" second case reused a schedule whose attempt was already recorded, and did not stop the holder it replaced.
- Its runner stand-in had no `held(runId)`.
- I added five tests.

## Commits
1. `0fed48e feat(shared)`: `CaptureStartedBy` gains `"schedule"` (packages/shared/src/api/capture.ts:60). `SERVICE_ERROR_CODES` gains `CHECK_HELD` (packages/shared/src/api/errors.ts:39). The library exports `projectPolicy` (packages/library/src/repo/index.ts:4).
2. `531435d refactor(service)`, the door:
   - `startProfileRun` is at routes/capture.ts:205. It holds the route's own steps, moved and unchanged. The route (routes/capture.ts:302) keeps only `requireWritable`, the body's reading and `profileRunOptions`.
   - downloads.ts gains:
     - `RunEnd` (:101), with fields `runId, state, report?, cut, errorCode?`;
     - `codeOf`;
     - `heldIn(projectId)` (:170);
     - a `launch(…, onEnd?)` parameter, told once from the registered work's `finally` (:344), after `forget` and `settle`;
     - `start(s, projectId, url, opts, how?)` (:500), which passes `how.startedBy` to the Capture screen's queue (default `"desktop"`) and `how.onEnd` to `launch`.
3. `acddafb feat(service)`, the holder:
   - `apps/library-service/src/profile-checks.ts`, which holds `SIGN_IN_WAIT_MS` :55, `CheckHold`, `scheduledRunOptions` :128 and `ProfileChecks` :174.
   - Its unit test.
   - The wiring in state.ts:
     - option `profileCheckTickMs` (beside `zoteroTickMs`);
     - field :477;
     - starts at :1386, :1591, :1612 and :1624, beside the Zotero scheduler's starts;
     - stops at :1584 and :1811;
     - `lockEncryptedNow` → `forgetProject` :2910, inside the encrypted branch;
     - `afterUnlock` → `projectOpened` :2852.
4. `611e849 test(service)`: `profile-checks-service.test.ts`, the real service.

## How the holder works (profile-checks.ts)
- **`startScheduler`** (:192) makes a NEW `DueCore` for each opening. It runs only for a read-write library. The core's tick comes from `opts.profileCheckTickMs`.
- **`items()`** (:311) never reads a locked project or one whose lock is pending. After each read it checks the lock again and drops a project that was locked meanwhile. A schedules file that cannot be read, or one in a newer format, gives no item for that project and writes one fixed note per project until the file reads again. A closed library answers `[]`.
- **`obstacle`** (:337):
  - any check going, in any project, from any core → `busy`;
  - a locked project → held;
  - otherwise `hold()` (:239), in this order:
    - `read-only`: the library is not read-write, a move is under way, the service is shutting down, or the library is closing;
    - a locked project answers 423;
    - `busy`: a check of the project is going, the runner holds a run of it, or `captureStopping` is set;
    - `run-waiting`: a run of the project is interrupted or in one of the `paused*` states;
    - `rules-unreadable`: `projectPolicy` answers null.
- **`begin`** (:359):
  - The check is counted as going before anything is awaited.
  - It calls the door with `startedBy: "schedule"` and an `onEnd` callback.
  - A refusal at the door is sorted by `verdictOf`:
    - held: 423, `CAPTURE_STOPPING`, `CAPTURE_RUNNING`, `RUN_ALREADY_RUNNING`, `ProjectLockedError`, `CaptureCancelledError`;
    - refused: `PolicyDeniedError` (outcome reason = the error's reason), `ACKNOWLEDGEMENT_REQUIRED` (reason = the message);
    - failed: `WORKER_UNAVAILABLE` (including any 503), the ApiError's own code, otherwise `CAPTURE_FAILED`.
  - After a start, the attempt is recorded at once. The holder then waits for `onEnd` or a lock:
    - `finished` → completed, with counts `created`, `newlyUnavailable`→removed, `reappeared`→back, `edited`, `failed+incomplete`→notSaved;
    - any `paused*` state → paused;
    - `stopped` → stopped;
    - `failed` with `LEGAL_BASIS_REQUIRED`, `POLICY_CHANGED_RUN` or `POLICY_DENIED` → refused, with the report's reason or else `plainReason`;
    - anything else → failed with the code, else `CAPTURE_FAILED`;
    - cut or forgotten → nothing is recorded, and the core is told `endedByLock`.
- **`record`** (:418) records nothing while the project is locked or the library is closed:
  - `NotFoundError` is swallowed silently, and an attempt that meets it stops all further writes;
  - `PolicyDeniedError` is swallowed with one fixed note;
  - anything else is swallowed with another fixed note.
- **`forgetProject`** (:220) does three things: `core.forget`, drops the project from the unreadable set, and settles each of its checks at once. So `run` settles at a lock even before the runner's `finally`.
- **`checkNow`** (:274) runs in this order:
  - 423 for a locked project;
  - reads the schedule (NotFoundError if missing);
  - a hold → 409 `CHECK_HELD`, with the hold's text and the hold as its reason;
  - `begin` with trigger `"now"`;
  - `noteAttempt` once attempted;
  - a refusal or failure at the door is recorded, then re-thrown as the door threw it.

## Where each press point is tested
1. **One door.**
   - Unit tests: "a due check goes through startProfileRun with startedBy schedule…" checks the options (`until` and `maxItems` absent, `since` kept, the stored legal basis passed). "nothing else in the service starts a profile capture with startedBy schedule" scans the service's sources.
   - Service test: "the manual capture-profile route answers as before…" and test 1 (the queue says `schedule` or `desktop`).
2. **The manual route.** The existing `capture-routes.test.ts` (11) and `downloads-routes.test.ts` (47) are unchanged and pass.
3. **Held vs. attempts.**
   - Held: "held while another run … read-only … folder is gone", "the door's own 423, CAPTURE_STOPPING…", "held while the project's rules cannot be read" (unit and service; the service test checks the audit line count is unchanged).
   - Attempts: "a check the rules refuse … records the engine's reason" (asked again a day later, not at the next tick), "an acknowledgement withdrawn is recorded as refused", "the media helper … failed with the code, once", "how a run ends…".
4. **Lock.**
   - Unit: "a lock forgets the project's schedules in the core and the holder" (walks every string reachable from the holder), "a run cut by a lock records nothing more", "a locked project is never read…", "a project locked while its schedules are being read…", "…left out by the holder itself…", "checkNow of a locked project answers 423 before anything", "nextDueAt … undefined when … locked".
   - Service: "an encrypted project locked: no pass reads it; unlocked: … 2 minutes later", "a lock during a check cuts it and records nothing more…".
5. **R668.** Service test "a quit during a check does not start it again after the restart" checks the run reads interrupted, `holdOf` answers `run-waiting`, and the schedule is byte-equal to before.
6. **One at a time.** Unit test "one scheduled check at a time in the whole library, whichever core started it" stops and starts the scheduler mid-run. Service test 1 checks `mostAtOnce === 1`.
7. **Settling.** Unit: "stopScheduler returns at once while a run is going and while a read never answers; no timer is left". `run` settles at a lock through `forgetProject`.
8. **Fixed notes.** Unit test "every note the holder writes is fixed text". `log-fields.test.ts` (13) passes, and the log call goes through `kindNote`.

## The plan's duty list, line by line
| Duty | Where it is tested |
|---|---|
| `run`, `items()` and `obstacle` settle | stopScheduler test (the core's own `orStop`), lock settles `run`, service tests wait for `onEnd` |
| `busy` across cores | "one scheduled check at a time…" |
| Locked project left out; no `dueAt` or `noteAttempt` for it | the read-during-lock tests, nextDueAt locked, checkNow 423 (core memory stays empty) |
| New core per opening | "one at a time" test (memory is empty after a restart) |
| Attempt recorded right after the start | "the attempt is recorded once the run has started…"; service test 2 |
| Unreadable or newer file gives no item | "a schedules file that cannot be read, or a newer one…" |
| `rules-unreadable` hold | unit and service "held while the project's rules cannot be read…" |
| `PolicyDeniedError` on record swallowed | "recording refused because the rules became unreadable…" |
| Legal basis | first unit test and "no legal basis stored: none is passed…" |
| `activate` at unlock | unit "…waits 2 minutes from the unlock" and the service unlock test; both fail without `projectOpened` (mutation checked) |
| `NotFoundError` swallowed | "a schedule removed while its run was going…" (removed before and after the attempt) |

## Did the tests fail first?
- `profile-checks.test.ts`: it failed first because the module was missing (seen at the start of this attempt). After that, two of its cases failed for reasons in the tests themselves, which I corrected. I also checked one mutation: removing the re-check after a read (`profile-checks.ts`, in `items`) fails the "…left out by the holder itself…" test.
- `profile-checks-service.test.ts`: I wrote it after the wiring, so I proved it with mutations instead:
  - removing `forgetProject`, `projectOpened` and the rules hold failed the lock, unlock and rules tests (3 failed);
  - removing the scheduler's start at opening failed tests 1 and 2.

## Departures from the plan
- **`RunEnd` has no `reason` field.** The refusal's text comes from `report.reason`, as the plan's Decisions say.
- **`ProfileChecks` constructor.** It takes an optional `deps` (the library's functions and the door), so tests can pass stand-ins. The plan does not specify a constructor.
- **Two extra methods on `ProfileChecks`:** `memory()` (tests) and a private `stateOf`, the service state from the last `startScheduler`, which `holdOf` and `nextDueAt` use.
- **Check now beside another project's scheduled check.** `checkNow` is held only by its own project's holds, so it can start while another project's scheduled check runs. R827 (7) speaks of "another download of the project". A pass never starts while any check is going.
- **`forgetProject` only for encrypted projects.** It is called inside `lockEncryptedNow`'s encrypted branch, where the downloads are cut. A plain project has nothing to lock.
- **A locked project is held as "locked"** inside a pass. `holdOf` answers 423 for it, because `CheckHold` has no value for a lock.

## NEEDS A RULING
1. **`nextDueAt(sch)` cannot know the project.**
   - The plan: `nextDueAt(sch: ProfileSchedule): string | undefined`.
   - What I found: `ProfileSchedule` carries no project id, and ids are not unique across projects (a restored copy keeps them). The two-minute wait after an unlock and the lock check both need the project.
   - What I built: `nextDueAt(sch, projectId?)` (profile-checks.ts:254). Without the project, the answer leaves out the wait after an unlock and does not check the lock (Task 4's route answers 423 first in any case).
   - Recommendation: Task 4 passes the project id. The second parameter could become required.
2. **The sign-in wait (R827 (6)) is not built.**
   - The plan: stop a run whose journal "has not left queued" within 15 minutes.
   - What I found: a run moves to `downloading` before its listing (packages/library/src/capture/download-run.ts:250). The listing is one worker job, during which the browser sign-in is read and the computer may ask for permission. Nothing is written to the journal until the list comes back. So the journal cannot tell an unanswered prompt from a long channel's listing.
   - What I built: no stop. `SIGN_IN_WAIT_MS` is exported but unused. The test "a run that is listing or downloading after 15 minutes is NOT stopped" pins this.
   - Options: (a) leave it out for stage 1; (b) have the worker report "permission asked" as its own journal state, which changes the library and the worker.
   - Recommendation: (a), and drop S19 for now.
3. **Check now's 409 message.**
   - Task 3 is meant to add no sentence, but an ApiError needs a message.
   - What I built: `CHECK_HELD_TEXT` (profile-checks.ts:64) copies the plan's S26, S24, S25 and S42 word for word. The hold is the error's reason.
   - Recommendation: Task 4 replaces the map with its `SCHEDULED_CHECK_TEXT`.

## Sentences a person can read
None are new beyond the four plan sentences copied word for word in `CHECK_HELD_TEXT`:
- S26: "Waiting: the library cannot be changed right now."
- S24: "Waiting: a download of this project did not finish. Press “Resume downloads”, or stop it, and checks go on."
- S25: "Waiting for another download of this project to finish."
- S42: "Waiting: this project's rules cannot be read. Repair them on the Governance screen, and checks go on."

The notes go to the log only: "profile checks: a project's scheduled checks could not be read; none of them runs", "profile checks: a check could not be recorded, because the project's rules cannot be read", "profile checks: a check could not be recorded".

## Runs
Each was a single file in the foreground, at `nice -n 10`, with `NODE_OPTIONS=--use-openssl-ca` and `--testTimeout 120000`.

| File | Result |
|---|---|
| `src/profile-checks.test.ts` | 28 passed |
| `src/profile-checks-service.test.ts` | 6 passed (about 34 s) |
| `src/capture-routes.test.ts` | 11 passed |
| `src/downloads-routes.test.ts` | 47 passed |
| `src/zotero-sync-scheduler.test.ts` | 43 passed |
| `src/lock-during-zotero.test.ts` | 15 passed |
| `src/log-fields.test.ts` | 13 passed |
| `src/due-core.test.ts` | 22 passed |
| `@ao/shared src/api/boundary.test.ts` | 19 passed |

`nice -n 10 pnpm -r typecheck`: all 9 packages Done, exit 0.

**The service test runs in real time.** Its waits count the core's passes (1 s ticks) and the runs' ends; each test takes a few seconds. Under heavy load that only makes it slower, but it does mean the test depends on the real tick firing. The wall clock is the service's injected `now`.

**Scratch files.** I created `pc-orig.ts` and `state-orig.ts` in my session scratchpad (`/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/`) for the mutation checks. They are left there; they are outside the repository.
