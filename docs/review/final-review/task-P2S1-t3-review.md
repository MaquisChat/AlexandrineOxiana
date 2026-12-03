# Task P2S1-t3 (the scheduled run): adversarial review

Range 2d10735..611e849, worktree `.claude/worktrees/p2-t3`, branch `p2s1-t3-run`. I changed no product code and committed nothing. My two probe files (`zz-review-probe-service.test.ts`, `zz-review-probe-unit.test.ts`) were run and then removed by name. Each mutation was applied alone and restored with `git checkout --`. At the end `git status --short` is empty. The implementer left two files in the session scratchpad, `pc-orig.ts` and `state-orig.ts`. They are not mine and I did not touch them.

## Verdict: READY WITH FIXES

The door, the holds, the lock and memory rules, the rules-unreadable hold, the logs and the interface all hold. The weak point is the run's END. In three real situations the holder records the wrong outcome:
- a refusal by the rules after the door;
- rules changed during the run;
- a library move.

In the move case the one-at-a-time guard is also broken. Nothing is captured that the rules refuse: the engine stops each of these runs itself.

Count: 0 Critical, 4 Important (two of them NEED A RULING), 6 Minor.

## Important

**I1. A refusal by the rules at the run's own start is recorded as `failed CAPTURE_FAILED`, and the engine's reason is lost.**
- Where: profile-checks.ts:169-171, together with downloads.ts:346.
- Why: the library's `segment` writes the run `failed` with code POLICY_DENIED and the reason, then throws the `PolicyDeniedError` (download-run.ts:397-405). No report is made. `codeOf(PolicyDeniedError)` is undefined, because that error has no `code` field, so `RunEnd.errorCode` is empty.
- Probe B (real service): the rules were changed to drop `downloader` after the door allowed the check and before the run's own decision.
  - The run journal: failed, "Capture method downloader is not enabled for this project".
  - The schedule: `{kind:"failed", code:"CAPTURE_FAILED"}`.
- The same happens for a store refusal that is not about the legal basis.
- The unit stand-in hands `errorCode: "POLICY_DENIED"` (profile-checks.test.ts:414-415, 704). The real runner never delivers that, so the test passes over the gap.
- What a researcher meets: "failed" with a generic text, where the plan asks for "could not run: {reason}" (S16).
- Fix: in `launch`, give a thrown `PolicyDeniedError` the code POLICY_DENIED and pass its reason. Or have the holder read the run's journal reason when the code is missing.

**I2. Rules changed during a run are recorded as `failed POLICY_CHANGED`, not `refused`.**
- Where: profile-checks.ts:75.
- Why: the engine ends the run with errorCode `POLICY_CHANGED` (profile-capture.ts:504). `POLICY_CHANGED_RUN` is only the key of its reason text. REFUSED_CODES lists the latter, which the plan also names wrongly.
- Probe A (real service): the rules were changed while a video job was held, then the job was let go. The outcome is `{kind:"failed", code:"POLICY_CHANGED"}`.
- The unit test pins the code that never occurs (profile-checks.test.ts:413).
- Fix: add `POLICY_CHANGED` to REFUSED_CODES. The reason is then the report's own reason.

**I3. A library move during a scheduled check records a false `failed`, and frees the one-at-a-time guard while the run goes on. NEEDS A RULING.**
- Where: downloads.ts:340-352 together with afterMove (:424-470), and profile-checks.ts:395-410.
- What happens: the move's drain halts the run. The runner's `finally` tells `onEnd` with state `downloading`, cut false and no code. The holder records `failed CAPTURE_FAILED` and drops its `going` entry. `afterMove` then continues the same run by itself, without `onEnd`.
- Probe D: lastOutcome `failed CAPTURE_FAILED`, while the run journal reads `finished`.
- Probe F: after the move, project B's check started while A's continuation was still held by the runner. Starts were [A, B], and both projects were held by the runner at the same time. That is two scheduled runs at once, which the Global Constraints forbid.
- Options:
  - (a) A halted run (`h.halted && !h.cancelled`, ended by CaptureCancelledError) is not an end. `onEnd` is passed on to the continuation, and is told only when the continuation ends or is dropped.
  - (b) The holder treats an end with `state` downloading or waiting, no code and not cut as "not ended". It records nothing, and keeps the project busy while `downloads.heldIn` holds it.

  (a) is the right one. (b) is smaller.

**I4. A check that waits for ever cannot be freed by the researcher. NEEDS A RULING (this was press point 8).**
- I agree with the implementer and with R834 (2) that the journal cannot tell an unanswered permission prompt from a long listing. In Probe E the run read `downloading` and nothing more was written while the listing job was held.
- But the consequences are worse than reported:
  - While the check waits, no pass of the core runs at all (0 passes in 6 s at a 1 s tick), so every other project's check waits behind it.
  - Stop from the downloads list answers 200, but the run does not end: after 7 s there was still no end and the holder still had `going: 1`. The run is not recorded as `stopped`, and the others are not freed. The cause is that the listing is given only the cut signal (download-run.ts:392, `signal: ctl.signal`), not the Stop's signal (`requestedSignal`).
  - Only a quit, or a lock of an encrypted project, frees it.
- I could not tell from the stand-in worker whether the real worker would end the job if it were asked. The library never asks.
- What a researcher meets: scheduled checks silently stop everywhere, and Stop seems to do nothing.
- Options:
  - (a) Pass the Stop's signal into the listing (a library change, as the plan's 7a already foresaw: "the worker's listing must honour the run's stop").
  - (b) Accept it for stage 1 and list it.

  I recommend (a).

## Minor
- M1. "Check now" in project B while project A's scheduled check runs starts a second run (unit probe U7: two runs going). This is the implementer's stated departure. R827 (7) speaks only of the same project, and the plan's "one scheduled check at a time in the library" can be read to include it. NEEDS A RULING, though accepting it is reasonable: it is a deliberate act.
- M2. If the door never answers, `going` is never cleared, even across `stopScheduler` and `startScheduler` (U8: `going: 1` after a restart of the scheduler). No check runs again until the app restarts. The door awaits `state.workerClient()` and the video-tools catalogue. I did not prove that either can hang for ever.
- M3. `nextDueAt(sch)` without the project answers a due time for a locked project (U5: `undefined` with the project, `2027-03-12T09:03:00Z` without it). R834 (1) already makes the project required.
- M4. The door's order is not pinned by any test. Mutation 18 (the acknowledgement asked before the rules) survives capture-routes, downloads-routes and the holder's tests. Mutation 19 (the second `requireUnlocked` removed) survives capture-routes. Both gaps are older than this task, but press point 1 relies on them.
- M5. Three lines of the holder are untested:
  - the `noteAttempt` of Check now (Mutation 21 survives);
  - the guard at the head of `runDue` against a stale core or a lock (Mutation 24 survives);
  - the `end.cut` test (Mutation 17 survives the unit and service files). The quit path is kept only because the record is refused for another reason.
- M6. The comment on `heldIn` and the head comment both claim "one scheduled check at a time". I3 and M1 show where that is not true.

## What I proved, per press point
1. **One door.**
   - `startProfileRun` is the route's steps moved, in the same order, with nothing skipped. I checked this by reading the diff.
   - The existing tests are unedited (not in the diffstat) and pass: capture-routes 11, downloads-routes 47.
   - Only profile-checks.ts:385 passes `"schedule"`. No route body can set `startedBy`.
   - Mutation 25 (startedBy dropped) is killed by the service test.
2. **A refused check stays refused.**
   - Refused at the door: 2 audit lines (the deny and the outcome), and none more over 23 simulated hours of passes (Probe C).
   - Refused after the door: see I1 and I2. Nothing is stored, but the outcome is mislabelled.
   - The next day's attempt cannot be shown in the real service, because the 1-hour steady floor follows the real monotonic clock. The core's tests cover it.
3. **Rules that cannot be read.** Over 200 ticks: no door call, no write, one read per tick, no note. After the repair the check runs (U1). The service test's audit count is unchanged. The swallow of a refused record is killed by Mutation 11.
4. **Locks and memory.**
   - The forget is killed by Mutations 12, 13 and 15.
   - A locked project is never read (the implementer's service test, and Mutation 15).
   - In Probe E the holder's memory held only ids (no address) while the check went on.
   - I did not dump V8 closures. While the runner still holds `onEnd` after a lock, `begin`'s closure keeps the schedule (with its address) until the cut run's work returns.
5. **Twice, never, loops.** Two at once can happen after a move (I3, Probe F). Quit and restart: the run is interrupted and the check held `run-waiting` (the implementer's test passes three times). I did not probe the clock set back or a schedule removed mid-run beyond the implementer's tests.
6. **Held is not attempted.** For read-only, held by the runner, interrupted, starting, shutting down, the door's 423, CAPTURE_STOPPING and RUN_ALREADY_RUNNING: over 52 ticks, 0 writes. Pre-door holds ask the door 0 times. Door holds ask it once per tick with 0 writes; that is not a busy loop, and an allowed capture decision is not audited. Every hold is killed by Mutations 2-7.
7. **Settling.** `stopScheduler` returns while the door hangs (U8). See M2 for the guard left behind.
8. **The sign-in wait.** See I4.
9. **Check now.** The 409 texts are word for word S26, S24, S25 and S42 (each found exactly once in the plan and in the code). Its count for the due time is untested (M5).
10. **Unreadable or newer file.** The implementer's test passes. The one-note-per-project rule is killed by Mutation 22.
11. **Logs.** There are three fixed notes, sent through `kindNote`. No address, handle, project or reason can reach a log line.
12. **Mutations.** See the table below.
13. **Interface.** As in the plan, except `nextDueAt(sch, projectId?)` (R834 (1)), the extra `memory()`, and an optional `deps` argument on the constructor. `CheckHold` includes `"rules-unreadable"`. `RunEnd` and `start(…, how)` are as in the plan.

## Mutations (each alone, then restored)
| # | Line kept | Result |
|---|---|---|
| 1 | busy while any check is going (obstacle) | killed |
| 2 | `heldIn` hold | killed |
| 3 | run-waiting hold | killed |
| 4 | rules-unreadable hold | killed |
| 5 | shuttingDown hold | killed |
| 6 | startsHeld hold | killed |
| 7 | the door's 423 counts as held | killed |
| 8 | acknowledgement counts as refused, not held | killed |
| 9 | PolicyDeniedError at the door counts as refused | killed |
| 10 | attempt recorded right after the start | killed |
| 11 | PolicyDeniedError on a record swallowed | killed |
| 12 | `core.forget` at a lock | killed |
| 13 | a lock settles the check going | killed |
| 14 | a new core per opening (old core reused) | survived; equivalent, since `stopScheduler` always clears the core first |
| 15 | a locked project skipped before its read | killed |
| 16 | refused classification at the run's end | killed |
| 17 | `end.cut` records nothing | survived (unit and service) |
| 18 | the door asks the rules before the acknowledgement | survived (capture-routes, downloads-routes, holder) |
| 19 | the door's second `requireUnlocked` | survived (capture-routes) |
| 20 | `cut: h.cancelled` in `onEnd` | killed (service) |
| 21 | Check now's `noteAttempt` | survived |
| 22 | one note per project for an unreadable file | killed |
| 23 | re-check of the lock after a read | killed |
| 24 | the guard at the head of `runDue` | survived |
| 25 | `startedBy` passed to the queue | killed (service) |

## Runs
Each was a single foreground run at `nice -n 10`.

| File | Result |
|---|---|
| profile-checks.test.ts | 28/28, three times |
| profile-checks-service.test.ts | 6/6, three times (about 60 s each) |
| capture-routes | 11/11 |
| downloads-routes | 47/47 |
| zotero-sync-scheduler | 43/43 |
| lock-during-zotero | 15/15 |
| due-core | 22/22 |

`pnpm -r typecheck`: every package reported Done.

## What I could not check
- Whether the real media worker would end a listing if it were asked (I4).
- V8 closure contents after a lock.
- The clock set back, and a week asleep, in the real service. These need the steady clock, which the service test cannot move.
- A schedule removed or paused during its own run, beyond the implementer's tests.
- Mutations 19 and 24 against downloads-routes and the service test.
