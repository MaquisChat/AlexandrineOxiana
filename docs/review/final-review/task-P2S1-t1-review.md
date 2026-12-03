# Task P2S1-t1 — the timing core: review

Reviewer: fresh, did not build it. Worktree `.claude/worktrees/p2-t1`, branch `p2s1-t1-due-core`, range `755451f..4278dcb` (two new files only; `git diff --stat` confirms).

## Verdict: READY WITH FIXES (one Important)

Runs (foreground, one at a time):
- `due-core.test.ts`: 15 passed.
- `zotero-sync-scheduler.test.ts` (unchanged): 43 passed.
- `pnpm --filter @ao/library-service typecheck`: clean.

The interface is exactly the plan's "Produces" block: names, parameters, the three constants (60_000 / 120_000 / 3_600_000), `debug` optional, `memory()` shape. Nothing extra is exported.

## Important

**I1. A forgotten (locked) group's item objects stay reachable inside the core while another group's run goes on.**
- Where: `apps/library-service/src/due-core.ts:205` (`read`), `:211` (`due`), `:241` (`await this.runOne(picked)`).
- What happens: `passOnce` keeps the whole `items()` answer, every group's objects, in its frame for as long as the picked run lasts. `forget(A)` clears the maps, but A's items stay alive until the run of B has ended. A whole-channel capture of B can take hours.
- Why it matters: the plan says "forget: every mark and cached item of the group goes". Task 3 says "the holder caches nothing but the last `items()` read inside the core". If Task 3's items carry the schedule (address, handle), they stay in memory after a lock: R30/R50.
- Who meets it: anyone with two scheduled projects, one of them encrypted, that is locked (by hand or automatically) while the other's check runs.
- How I know: a throwaway test run with `--expose-gc`, removed afterwards. Group B's run is held open, `forget("A")` is called, A is left out of `items()`, and `gc()` is forced:
  - "A item objects still reachable during B's run: 1 of 2";
  - after B's run ended: 0.
- Smallest fix: choose the item in a helper that returns only `picked`, or clear `read`/`due` before `await this.runOne`. Add a WeakRef test, or an equivalent test with `items()` returning objects that hold a marker.

## Rare situation (listed, not built)

**R1. `stop()` never returns if `items()` or `obstacle` never settles.**
- Where: `due-core.ts:119-125`. `await this.passing` is woken only around `run` (`:272`), not around `:205` or `:221`.
- How I know: a probe in which `items()` never settles. The test's `afterEach` `await core.stop()` hung until the 60 s hook timeout. This is a hang by construction (a promise that never settles), not machine load.
- Why it matters: Task 3 awaits `stopScheduler` at close, lock, quiesce and shutdown, so a hung read or a `holdOf` that waits on a library lock held by the closing code would hang the close.
- Fix: race the reads with the same wake as the run, or leave it to Task 3 (see below).

**R2. Two runs at once after stop and start while a run is still going.**
- Where: `due-core.ts:111-125`, `:272`. `stop()` deliberately does not wait for a run already started.
- What happens:
  - `await stop()` and then `start()` while group A's run continues: 2 minutes later, group B's item starts beside it.
  - With `stop()` not awaited before `start()`, during a slow `items()`: the old pass carries on (`this.stopped` is false again) and the new core's pass also runs.
- How I know: probes P3 and P2. Both showed starts ["a","b"] with two runs open.
- When it happens: `state.ts:1582/1602/1613` restart the scheduler after a refused library move (`quiesce`) without waiting for the runs.

**R3. `dueAt()` puts a forgotten group's key back into memory.**
- Where: `due-core.ts:153-155` and `:293-295`. `parts()` writes `future` when the base is dated in the future.
- How I know: probe P1. `forget("A")`, then `dueAt(itemOfA)` with a future `lastAttemptAt`, gave `memory()` = `{groups:["A"],keys:["a"]}`.
- The same happens through `noteAttempt` for a forgotten group (`:148-150`, a "Check now" that ends after the lock), and through a pass if `items()` still returns the locked group.
- Only ids and times are kept, and only if Task 3 queries a locked project, which its list answers 423 for. Fix: no write from a public query, or Task 3 never calls it for a locked project.

**R4. Clock leaps can satisfy a 2-minute wait or the own interval early.**
- The longer of the two clocks counts (`:284`).
- A wall clock set forward within 2 minutes of opening ends the 2-minute wait at once.
- A steady-clock leap with a stale `items()` gives a rerun at once (probe P10: two starts one tick apart).
- The 1-hour steady floor still holds against the wall-clock case.
- Refuted (probe P7): a wall clock set back 2 days, then forward again, in the same process gives no second run; the own mark holds.

**R5. `run` never settling, or `items()` never settling, means the timer is never re-armed.**
- Where: `:178-183`. The core is never armed again: no check runs until `stop`/`start`.
- How I know: probe P4 showed 0 timers after 10 days with one run open; probe P5 likewise.
- By design ("one at a time"). It is the caller's to guarantee (see Task 3).

## Minor (listed, not built)

**m1. Rules in the head comment that no test catches.** Each mutation survived the whole file:
- `obstacle` throwing lets the item run (U1);
- the obstacle-failure note said at every pass (U2);
- `run` rejecting counted as not attempted (U3);
- `forget` during `items()` not re-read (U4), and during `obstacle` (U5);
- `dueAt` on a stopped core not Infinity (U6: test 15 uses a paused item, so `this.stopped` at `:280` is untested);
- `everyMs` 0 or NaN not refused (U7);
- "the LONGER of the two clocks" replaced by wall-clock only (U8): no test sets the wall clock BACK against an own mark or a start/activation mark;
- no `unref` (U10);
- `tried` kept after a forget during a not-attempted run (U11).

The implementer's three open choices are therefore not pinned by any test.

**m2. Guards in test 15 that only hold because another guard covers them.** The `if (this.stopped) return` checks at `:206` and `:242` survive removal (M15b, M15c). `parts()` answers Infinity on a stopped core, and the woken race returns `undefined`. The behaviour is guarded; the lines are redundant.

**m3. The name "(one timer, re-armed)" of the 3-day-sleep test claims more than it checks.**
- Fake timers fire no missed ticks on `setSystemTime` for an interval either, and `getTimerCount()` counts an interval as 1. So the test would pass with a `setInterval`.
- `setInterval` is caught by test 2 instead (mutation M2b, overlapping passes).
- "One, not three" itself comes from the due rule, which the own count and `lastAttemptAt` guard twice over. Test 4 likewise survives either guard alone.

**m4. Unreadable dates mean the item runs.**
- An item whose `countFrom` cannot be read and has no `lastAttemptAt` runs 2 minutes after opening, then daily by its own count only (probe P9: starts at 2, 1442, 2882 min).
- An unreadable `lastAttemptAt` falls back to `countFrom`, often long past, so the item is due at once.
- Where: `:75-78` and `:298-300`.
- Is "at once" safe? For an unattended capture it means a capture from a damaged schedule. It is bounded by the 2-minute wait and the own count, but Task 2/3 should refuse such a schedule instead.

**m5. The "obstacle that throws" note is said once and the item stays held for good.** A permanently throwing `holdOf` gives a check that silently never runs, apart from one debug line. That is Task 3/4's to show (Review Focus 2).

**m6. A design question, not a defect of this task (needs a ruling if it matters).**
- After a nightly sleep, a check that fell due overnight starts at the first tick after waking, as soon as 1 s after the lid opens (probe P6: started at 1443 min, the moment of waking).
- Wi-Fi may not be up yet. A failed attempt then waits the full interval (a day or a week).
- The plan's 2-minute wait covers opening and unlocking only. The Zotero scheduler behaves the same way.

## Fake clocks: are the tests honest about them?
A sleep is `vi.setSystemTime` (the wall clock jumps, the steady clock stands, no timer fires). That matches macOS, where `performance.now`/libuv timers do not advance during sleep.

The "wall clock leaping a week" test moves the two clocks apart in the right direction.

Gaps:
- No test moves the steady clock without the wall clock.
- No test sets the wall clock back against a start, activation or own mark (see m1, U8).

## Mutation table
Each mutation was applied to `due-core.ts`, the whole test file was run, and the file was restored with `git checkout`.

### Guarding the fifteen named tests

| Mutation | Result |
|---|---|
| M1 no 2-minute wait after start | RED: tests 1, 4, 6, 7, 8, 10, 11 |
| M2 no ordering | RED: test 2 |
| M2b arm before the pass (passes overlap) | RED: tests 1, 2 |
| M3 two timers at start | RED: tests 1, 2, 3, 5, 6, 11, 15 |
| M4 a week read as a day | RED: tests 3, 4 |
| M5 held counted as an attempt | RED: test 5 |
| M5b obstacle ignored | RED: test 5 |
| M6 the mark is not put back after `attempted:false` | RED: test 6 |
| M7 `lastAttemptAt` ignored | RED: tests 2, 7, 9, 12, 13 |
| M8 no own count | RED: tests 8, 13 |
| M9 no future pin | RED: tests 9, 13 |
| M9b the pin re-seen at every call | RED: test 9 |
| M10 no steady floor | RED: test 10 |
| M11 a lock does not end the pass | RED: test 11 |
| M12 no group wait | RED: test 12 |
| M13 `forget` keeps future pins | RED: test 13 |
| M13b the mark is put back even after `forget` | RED: test 13 |
| M14 a note at every failing pass | RED: test 14 |
| M14b `items()` undefined read as none | RED: test 14 |
| M15 `stop` leaves the timer | RED: test 15 |
| M15b / M15c the stopped checks at :206 / :242 removed | SURVIVED (redundant, m2) |
| U9 "since" counted on the steady clock only | RED: test 10 |
| U12 `tried` not cleared at the end of a pass | RED: tests 5, 6 |

### Rules no test catches
U1–U8, U10, U11 all SURVIVED (see m1).

Every one of the fifteen tests goes red under at least one mutation of the line it guards.

## What Task 3 must do because the core does not
1. **Make `run` always settle**, and settle at the run's real end: `onEnd` from `launch`'s `finally`, including the sign-in wait. **Make `items()` and `obstacle` always settle, quickly**, and never wait on a library lock the close holds. Otherwise the core never ticks again (R5) and `stopScheduler` hangs (R1).
2. **Answer `busy` from `obstacle` while ANY scheduled run is still going, in any project, whichever core started it.** `stop()` does not wait for a run, so a restart (a refused move at `state.ts:1582/1602/1613`, a reopen) can otherwise start a second check beside it (R2).
3. **Leave a locked project out of `items()` before or with `forget`.** Never call `dueAt`/`nextDueAt` or `noteAttempt` for a locked project or after a lock (R3). Until I1 is fixed, keep addresses and handles out of the item objects given to the core, or accept the window.
4. **At close, make a new core for each opened library, or `forget` every group**: marks (ids and times) survive `stop()`/`start()` by design.
5. **Record the attempt (`recordScheduleAttempt`) right after the start, as the plan says.** The core's own count lives only in this process: an attempt not written (or a `run` that throws before writing) is run again 2 minutes after the next opening.
6. **Never let `holdOf` throw in steady use, and show a schedule whose dates cannot be read**: the core keeps a throwing obstacle held for good with one debug line (m5), and runs an item with unreadable dates (m4).
7. **Call `activate(projectId)` at every unlock** (`afterUnlock`). The 2-minute wait after an unlock exists only through that call.

## What I could not check
- Real macOS sleep and wake: whether `performance.now` stands still across a real sleep, and what the network is like in the first seconds after waking.
- Whether V8 keeps `read` alive in every build. I showed it on this machine's Node 22 with `--expose-gc`.
- `pnpm -r typecheck` (only the service's typecheck was run, as the brief says).
- Task 3's actual use of the core (not built yet).

The worktree was left clean: `git status --short` is empty, and each probe file and scratch script was removed by its exact name.
