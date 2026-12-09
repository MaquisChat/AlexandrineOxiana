# Round 29, stage 3 (FR-828 point 4): second look at the fix round

**Verdict: READY WITH FIXES.** The product code holds. I found no order of events in which the screen shows a project
unlocked while the service has it locked because of this branch. The bound holds whatever the wall clock does. No key
or content stays readable. Two ruled guards still have no test that fails by assertion: the `lockEpoch` raise at the
press (R-U), and `lockSettled`'s own timer (R-F2). Both are fixes to tests only, and each has a probe here that bites.
Everything else is Minor.

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/rehearsal`, branch `r29-s3-lock-waits`. Checked first: HEAD 3c4c6cd,
branch right, status empty. At the end: HEAD 3c4c6cd, status empty, no probe file left in the worktree, no process of
mine running. Logs, the mutation driver and the probe texts are in
`/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29/S3-look-*`. I kept them as evidence.

## 1. The ruled points

| Ruling | Built? | Where, and my evidence |
|---|---|---|
| R-U | as ruled | Library.tsx 935-944. `markLocked(project.id)` and `lockEpoch.current += 1` run before `await api.projects.lock`, and `readTranscriptions()` runs after it. Nothing is marked after the answer. A failure goes through `edit` → `fail` with the old line. They run synchronously inside the click: `edit` calls `run()`, whose async body runs up to its first `await`. Red on c8a23b4: (1), (2), (5) fail by assertion and (4) fails by "label not found" (S3-look-11). |
| R-U2 | as ruled | The `locking` ref, its guard and its `finally` are gone (grep finds nothing). O7 puts the guard back and (4) fails by assertion: `expected 1 to be 2` (S3-look-mut-O7-…). |
| R-F2 | as ruled | projects.ts 188 takes `performance.now()`. state.ts 2940-2947 computes `left` once and computes `until` from it. Both engine waits and the one timer start in the same synchronous turn. The timer is cleared in `finally`. The comments are updated. |
| R-E | as ruled | state.ts 2939. Plain-project test: 1 ms at HEAD, 2003 ms on c8a23b4 (S3-look-10). |
| R-E2 | as ruled | The guard is the first statement inside the `try`. O8 (guard outside) and O5 (guard before the client check) fail by assertion in the unknown-id test. |
| R-F2b | as ruled | Both clock-back tests use `< LOCK_CANCEL_BOUND_MS + 1_000`. On c8a23b4 they give 6308 and 6310 (S3-look-10). |
| R-F2c | as ruled, with a gap | The committed timer test catches "timer not cleared" by assertion. Its count `>= 1` is met by the engine's two timers alone, so it does not show that the own timer exists or bounds anything (finding S3-L2). |
| R-C | unchanged | The pin test passes. |
| R-F4 | as ruled | "publishState after the wait" and "publishState removed" (O13) both fail by assertion in K21b. |
| R-F5 | as ruled | "await lockEncryptedNow" fails both tests by assertion (`the lock answered within 4 s`), with no time-out (S3-look-mut-await-own-steps-lock-during-change). |
| R-F6 | as ruled | "`{ unlocked: true }` at the bound" fails 5 tests by assertion. |
| R-F7 | as ruled | The `try/catch` stays. O4 (catch removed) fails by assertion in the unknown-id test. |
| R-F8 | as ruled | K21b: `beforeEnd` 2000, upper bound 3000, race 6000. K21e and K21f: < 1000. Close and shutdown: < 3000. B1 to B5 still fail by assertion (table below). |
| R-F10 | as ruled | One comment line above the lock step in e2e/whole-channel.spec.ts. |

Point 8 (nothing else moved): `git diff --name-only c8a23b4..3c4c6cd` lists only the seven named files. The diff is empty
for packages/library and services, and touches no other screen. The diff adds no string literals to product code. The
non-comment lines it adds are code only, and the "Locking the project" literal is unchanged. The commits carry only the
session's two trailers.

## 2. Findings

### S3-L1: Important (tests only). The `lockEpoch` raise at the press has no test that fails by assertion

**What is wrong.** Mutation O11 raises `lockEpoch` after the answer instead of at the press, keeping `markLocked` at the
press. It passes Library.lockWait 5 of 5 and Library.test.tsx 79 of 79 (S3-look-mut-O11-U-epoch-after-await-*.log).

**Why it matters.** It changes what the screen shows. Probe E1: a running-transcriptions read is sent when the screen
opens and answered while the lock's answer is held, listing a run of the locked project. The project's own read after
the answer then fails.
- At HEAD, no line is shown, during the wait or after (S3-look-15).
- Under O11, "Transcribing recordings" for the locked project shows during the wait and stays after the answer
  (S3-look-16, the probe fails by assertion).

**Fix.** Commit probe E1 (`S3-look-probe-ui-epoch.tsx.txt`) as a test in Library.lockWait.test.tsx. It passes at HEAD
and fails under O11 by assertion. Tests only.

### S3-L2: Important (tests only). `lockSettled`'s own timer has no test that fails by assertion

**What is wrong.** Two mutations of the timer pass all 28 tests of the stage file:
- O2 sets the timer at `left * 2` (S3-look-mut-O2-race-lost-…).
- O14 gives the engine the full 2 s instead of `left` (S3-look-mut-O14-…).

With today's engine, the engine's own deadlines hold the bound. They are set from the same reading in the same turn, so
the own timer is never the one that ends the wait. The timer test's `counted >= 1`, worded "lockSettled set its own
timer", is met by the engine's two timers alone. So nothing shows that the guard R-F2 asked for bounds anything.

**Evidence that a test would bite.** Probe P6 makes both engine waits never resolve (spies on the session's
`WorkerClient`). The lock then answers in 2002 ms at HEAD (S3-look-12) and in 3998 ms under O2 (S3-look-13).

**Fix.** Commit P6, with `took` from 1990 to under 3000 and the body `{ unlocked: false }`, in
fr825-service-lock.test.ts. Optionally, reword the timer test's message: the count includes the engine's timers.
Tests only.

### S3-L3: Minor (product, defensive). `left` has no upper clamp

**What is wrong.** With an `at` in the future, `lockSettled` waits longer than the bound. Probe P5 gives 3003 ms for
`at = now + 1 s`. A NaN `at` returns in 1 ms, and an `at` from 10 s ago returns in 1 ms (S3-look-12).

**Is it reachable?** No. The only caller is the route, which passes `performance.now()` taken a few synchronous
statements earlier.

**Fix (optional).** `Math.min(LOCK_SETTLE_BOUND_MS, Math.max(0, …))`. No test needed.

### S3-L4: Minor (product, UI). A failed lock leaves the screen locked while the service may still hold the key (point 2(b))

**As ruled, the safe direction.** These failures leave the service unlocked:
- the request never arrives (the network or proxy is gone);
- a 404 for an unknown project (the route's `projectParam`);
- a 409 or S6 when no library or session is open (then no key is held anyway);
- a 401;
- a synchronous throw inside `lockEncryptedNow` before `s.repo.lockProject` (from `getProject` or `stopFind`). This is a
  500 with the key still in the ring. A throw after `lockProject` is a 500 with the project locked.

**The way back is sound.** An unlock of an already-unlocked project answers `200 {"unlocked":true}` (probe P2,
S3-look-12). The screen then shows the project unlocked with "Lock project" again (probe U5 for the network gone, a
404 and a 409: S3-look-14). The cost is that the person must type the passphrase, and may take the unlock form as proof
that the project is locked. Only the failure line says otherwise. That line also stays beside the project after the
unlock, as the screen's other errors do.

**Judgement.** Acceptable as ruled.

**What I would do (no new sentence needed).** In the "Lock project" handler, on a failure, read the project list again
(`reloadProjects().catch(() => {})`). The screen would then follow what the service holds: still locked when the
service locked, unlocked with "Lock project" when it did not. Product code in Library.tsx, with one UI test (a 500 from
a service whose list still says unlocked).

### S3-L5: Minor (pre-existing, not from this branch). A late project-list read can briefly show a locked project unlocked

**What happens.** Probe U3 (S3-look-14):
1. The new-project dialog is cancelled, which reads the project list. That read is held.
2. "Lock project" is pressed.
3. The held list arrives saying the project is unlocked.

The screen then drops the unlock form and shows "Lock project" with no list, for one turn. The refused (423) reads then
mark it locked again. No decrypted content is shown, because the sources and collections reads are refused and
`forgetDecrypted` already ran.

**Not from this branch.** The same window existed before, and was wider (marked only at the answer).

**Recommendation.** No change this round. Note it for the list: a counter like `lockEpoch` checked in `showProjects`
would close it.

### S3-L6: Minor (tests). Two small weaknesses, no fault today

- **K21b's R-F4 check** (`some(n < waitBegan)`) would pass if any other `publishState` call fell between the spy's
  creation and the lock. Today none does, and the mutation is caught. A tighter form: the call just before `lockSettled`
  is `publishState`.
- **lock-during-change's two 4-second timers** are never cleared. When the lock answers in time, each fires about 4 s
  later and calls that test's own `release` again. That is harmless: the gate is per test, and resolving a promise twice
  does nothing.

## 3. Point 2: R-U on the screen

### (a) Can the screen show a project unlocked while the service has it locked?

Not because of this branch. The orders I tried, with evidence:

| Order | Result | Evidence |
|---|---|---|
| Lock pressed, unlock made while the answer is out, then the lock's answer | unlocked on both sides | committed test (2); S3-look-5 |
| The same, with the unlock's answer after the lock's | locked after the lock's answer while the unlock is still out (form shown, no list); unlocked after the unlock's answer | U2, S3-look-14 |
| Press while the project's first sources read is out | the late answer is dropped: the effect's clean-up aborts it when `locked` turns true at the press | U1 |
| Who reads `lockEpoch`? | only `readTranscriptions` (line 436) | grep |
| Do the other late reads check something? | collections (`live`), sources (`ac.signal.aborted`), review count (abort) and Load more (`pageGen`, bumped by `forgetDecrypted` → `staleMore`) each drop a late answer. The open source's panel is unmounted (`setOpenSource(undefined)`). | code |
| Two projects: press on Clinic, choose Dissertation while the answer is held, then the answer | Dissertation is normal, with no alert; Clinic is locked when chosen again | U4 |
| Failed requests: network gone, 500, 404, 409 | screen locked, with the failure line; the unlock form brings the project back | committed test (5); U5 |
| Press, then the screen left and opened again | analysis: `unlockedHere` goes with the screen; the reopened screen reads the list from the service, which says locked; the late answer only sets state on an unmounted screen | code |
| A `library.state` event during the wait | analysis (lines 476-497): it changes the mode, notices and index; `projectsLocked` only locks more (`markGoneLocked`); `open: false` leaves the screen. Nothing unlocks. | code |
| A late project-list read sent before the press | pre-existing, briefly unlocked controls, no content (S3-L5) | U3 |

The service side of the same orders, through the routes of a real test service (probe P1, S3-look-12):
1. Lock 1 with a transcription running answers `{"unlocked":false}` in 307 ms.
2. The unlock answers 200 `{"unlocked":true}` and re-offers the cut transcription (a second process).
3. Lock 2, sent at 530 ms, kills that process and answers `{"unlocked":false}` in 308 ms.

At the end the project is locked in the list and in the repository, `heldKeys` is 0 and nothing is left plain. With
processes that never exit (P1b), each lock answers at 2003 ms and nothing hangs.

### (b) Screen locked, service unlocked

See S3-L4: acceptable as ruled, with a sound way back. I would add the list re-read on failure.

### (c) Can one press send two requests?

Nothing is left of the `locking` guard. A double click sends one request (U6, and the committed "a double click on Lock
project sends one request"). The button is gone before the second click because `markLocked` runs inside the first
click's handler, and React flushes a click's updates before the next event. Enter pressed twice on the focused button
also sends one request (U6). Two lock requests of one project at the same time are harmless in the service (P1, and the
committed "a second lock during the wait").

### (d) Anything else that used the lock's answer as its signal

- `edit`'s `.then(refresh)` still runs at the answer. It re-reads only what is not locked: the reads are gated by
  `locked`.
- `readTranscriptions()` runs at the answer, once per answer (committed test (3)).
- `setError(undefined)` runs at the press, as before.
- Focus: the button goes at the press, so focus falls to the body (U6). Before this branch the same happened at the
  answer. No new loss.

Nothing runs at the wrong time.

## 4. Point 3: R-F2 in the service

**(a) The bound whatever the wall clock does.**

| Clock change | Answer | Evidence |
|---|---|---|
| back 60 s, at 150 ms or at the steps | 2001 / 2000 ms | S3-look-1 |
| back 60 s at 100 ms, then forward 120 s at 600 ms, settle held | 2003 ms | P4 |
| forward 60 s at 100 ms, then back 120 s at 200 ms, exit 300 ms, settle 800 ms later | answered at 1106 ms, after the settle (1106 ms) | P4b |

**(b) Never before the exit and the settle.** No `await` and no microtask lie between the route's `performance.now()`
and the engine waits' start. Everything in between is synchronous: `lockEncryptedNow`'s synchronous part,
`publishState`, then `lockSettled`'s body up to its `await`, which is `getProject`, `left`, `until`, both engine calls
and the timer. What a wall-clock step can still move is the few microseconds between `until = Date.now() + left` and
each `allUntil`'s own `Date.now()`. That would need an engine API taking a duration (a packages/library change). Not
worth it.

The "steps" moment of the committed tests simulates exactly that window's widest form, a step during the lock's own
steps. It is the only moment that catches "`left` from `Date.now()`": that mutation fails only the two steps-moment
tests (S3-look-mut-left-datenow-…). So the fixer's second moment is needed and correct.

**(c) The single timer.** Every path clears it:
- no client, a plain project, or an unknown id: it returns or throws before the timer exists; `finally` clears
  `undefined`;
- an engine call throwing synchronously: it lands in the `catch`, and `finally` runs;
- both waits early: `finally` clears it.

If `settledFor` threw synchronously after `processesEnded` had started, that one engine timer (2 s at most) would run
on. That is harmless, and the product never throws there. Measured: the timer test's handles are all cleared (S3-look-1).
Probe P3: `Timeout` handles were 2 before the lock and 2 again 50 ms after the answer, and `svc.close()` right after a
lock ended in 7 ms.

**(d) Odd `at` values.**
- `at` in the future: the wait is longer than the bound (S3-L3; unreachable).
- NaN: 1 ms.
- `performance.now()` against the engine's `Date.now()`: only the difference `left` passes between them, read in one
  turn, so they cannot disagree by more than that turn's microseconds.

**(e) Can `lockSettled` reject or run past the bound?** It cannot reject: the guard and both engine calls are inside the
`try` (O4, O5 and O8 are caught). It cannot run past the bound on any reachable path. P6 shows the own timer holds the
bound even when the engine waits never resolve.

## 5. Points 4 to 7

**4. R-E.**
- **Can `getProject` throw?** Yes, for an unknown id. But on the route it runs in the same synchronous turn as
  `lockEncryptedNow`, which has already thrown for an unknown id. Deletion, close or a gone folder cannot come between
  them. In any case it is inside the `try` (R-E2), so the route answers `{ unlocked: false }`.
- **Encryption switched on during a wait?** There is no route or engine call that turns encryption on for an existing
  project (searched). It is set at creation.

**5. The lock's own steps.** They are still `void`. "await" of them is caught by assertion (R-F5). The state is
published before the wait (R-F4). The body is asserted at the bound (R-F6). P2a in the review (the caller hanging up)
is unaffected by this round: the route is unchanged except for `at`.

**6. Paths that do not go through the route.** state.ts changes in one hunk, `lockSettled` only. The gone-folder,
kept-keys, reopen and close paths are unchanged (diff).

**7. The tests.**
- Every new test was run against c8a23b4's product files, put back for the run and restored after (S3-look-10,
  S3-look-11; status empty after each). The five service tests fail by assertion. Screen tests (1), (2) and (5) fail by
  assertion; (4) fails by "label not found".
- The `Date.now` spy is where the product reads: the engine's `allUntil`, `lockSettled`'s `until`, and the fake
  process. It is restored in a `finally` inside `lockWithClockSet`, failure or not, and the 150 ms timer is cleared
  there too.
- The UI stand-in really holds the lock's answer at each assertion: a promise released by the test.
- The absence checks follow a presence check of the same text before the press, so they cannot be absent for another
  reason.
- Test (2)'s late-answer part bites under O6, "markLocked at the press and after the answer" (S3-look-mut-O6-…).
- The fixer's "done differently" points all hold:
  - the two clock moments are needed;
  - the gate opened by the 4 s branch cannot make a slow lock pass, because the race has already picked "late";
  - the larger `try` is sound;
  - B3b is harmless (and so is my O14);
  - the three counted timers are the own one plus the engine's `processesEnded` and `settledFor`. `allUntil` makes a
    timer only when it has entries, so the count changes with the engine. The test asserts `>= 1` and "none uncleared",
    so a later engine change breaks it only if the engine leaves a timer of 2 s or less running at the answer, which
    would be a real leak (see S3-L2 for what `>= 1` does not show).

## 6. Mutations

Each mutation was applied alone, the file run, and the three product files restored with `git checkout --`. Status was
empty after each (driver `S3-look-mutate.py` and `S3-look-runmut.sh`). Logs are `S3-look-mut-<name>-<file>.log`. The
service mutations ran against `src/fr825-service-lock.test.ts`, the screen mutations against `Library.lockWait.test.tsx`
(and Library.test.tsx where noted).

| # | Mutation | Result |
|---|---|---|
| B1 | route `void state.lockSettled` | ASSERTION, 13 tests |
| B2 | only `processesEnded` | ASSERTION, 6 tests (K21c, K21d, clock forward, …) |
| B3 | old sequence, settle deadline counted again, own timer removed | ASSERTION: K21b `expected 4002 to be less than 3000` |
| B4 | bound left out (60 000) | ASSERTION, 6 tests (K21b, close and shutdown "late", clock back, timer test) |
| B5 | every project | ASSERTION: K21c `expected 2002 to be less than 1500` |
| F6 | `publishState()` after the wait | ASSERTION: K21b "the state was published before the wait began" |
| F7 | `await lockEncryptedNow` | ASSERTION in lock-during-change, both tests "the lock answered within 4 s" (no time-out) |
| F8 | `{ unlocked: true }` at the bound | ASSERTION, 5 tests |
| F9 | R-E guard removed | ASSERTION: plain project `expected 2003 to be less than 1000` |
| F10 | R-E guard inverted | ASSERTION, 14 tests |
| F11 | `left` from `Date.now()` | ASSERTION: the two steps-moment clock tests |
| F12 | `settledFor` after `processesEnded` | ASSERTION: clock forward 150 ms "the run had settled when the lock answered" |
| F13 | timer not cleared | ASSERTION: "every timer lockSettled set was cleared by the answer" |
| F14 | UI `markLocked` after the await | ASSERTION (1), (2), (5); (4) by "label not found" |
| F15 | UI `lockEpoch` not raised | lockWait passes 5; ASSERTION in Library.test.tsx (T-c) |
| F16 | UI `readTranscriptions()` before the await | ASSERTION (2), (3), (4) |
| O1 | `Math.max(0, …)` removed | NOT caught; harmless (`left` cannot go negative: computed in the same turn as `at`) |
| O2 | own timer at `left * 2` (race lost) | **NOT caught** (S3-L2); P6 shows 3998 ms under it |
| O3 | `until` from `at` | ASSERTION, 12 tests (answer before the exit) |
| O4 | `catch` removed | ASSERTION: unknown-id test |
| O5 | R-E guard before the "no client" return | ASSERTION: unknown-id test |
| O6 | UI `markLocked` at the press AND after the answer | ASSERTION (2) "the project is shown unlocked after the late answer" |
| O7 | UI old `locking` guard back | ASSERTION (4) `expected 1 to be 2` |
| O8 | R-E guard outside the `try` | ASSERTION: unknown-id test |
| O9 | UI `markLocked` of a wrong id | ASSERTION (1), (2), (5); (4) by "label not found" |
| O10 | route `at = Date.now()` only | ASSERTION, 13 tests (the wait collapses to about 1 ms) |
| O11 | UI `lockEpoch` raised after the answer | **NOT caught** (lockWait 5/5, Library.test 79/79) (S3-L1); probe E1 catches it |
| O12 | UI `readTranscriptions()` removed | ASSERTION (2), (3), (4) |
| O13 | `publishState()` removed | ASSERTION: K21b |
| O14 | engine given the full 2 s instead of `left` | NOT caught; harmless (the own timer ends the wait; the difference is the synchronous steps' time) |
| O15 | engine waits replaced by a never-resolving promise (own timer only) | ASSERTION, 8 tests (each waits the full bound) |

None was caught only by a time-out. No run failed by a time-out, so none needed a second run.

## 7. Measured times against each bound (this machine, other agents' tests running)

| Test | Bound | Measured |
|---|---|---|
| K21 | < 2000, ≥ exit | 306 |
| K21b | ≥ 1990, < 3000, race 6000 | 2001 |
| K21c | < 1500 | 10 |
| K21d | < 2000 | 301 |
| K21e, K21f | < 1000 | 7 or less |
| close, shutdown | ≥ 1990, < 3000 | 2001; 2001 (shutdown ended at 3958) |
| clock back (both) | ≥ 1990, < 3000 | 2001; 2000 |
| clock forward (both) | after exit and settle, < 2000 | 1106; 1113 (settle 1105; 1112) |
| plain project | < 1000 | 1 |
| timer test | < 1500 | 306 |
| lock-during-change, both | race 4000 | answered at once (file 3 passed, 12.1 s) |

All bounds keep at least about 900 ms of margin over what was measured, except the clock-forward upper limit
(2000 − 1113 ≈ 890 ms). Each still bites (table in section 6).

Final runs at HEAD (all pass):

| File | Result | Log |
|---|---|---|
| fr825-service-lock | 28 passed | S3-look-1 |
| lock-during-change | 3 passed | S3-look-2 |
| transcription-jobs | 45 passed | S3-look-3 |
| library-gone | 35 passed | S3-look-4 |
| Library.lockWait | 5 passed | S3-look-5 |
| Library.test | 79 passed | S3-look-6 |
| Library.firstReads | 18 passed | S3-look-7 |
| typecheck, service | exit 0 | S3-look-8 |
| typecheck, ui | exit 0 | S3-look-9 |

## 8. What I could not check

- A real wall-clock step and a real helper slow to exit after SIGKILL. All clock tests mock `Date.now`; all processes
  are the fake launcher.
- The screen in the real app: everything here is the screen's tests with the stand-in API.
- The leave-and-reopen and `library.state`-during-the-wait orders by a probe; they are answered from the code above.
- The end-to-end folder and the other lock-route files, which were not run, as the brief says.

## 9. Questions for the coordinator

1. **S3-L1 and S3-L2** (tests only). Commit probe E1 in Library.lockWait.test.tsx and probe P6 in
   fr825-service-lock.test.ts? Recommendation: yes, both. They are small, they pass at HEAD, and they fail by assertion
   under O11 and O2.
2. **S3-L4.** After a failed lock, read the project list again, so the screen follows what the service holds?
   Recommendation: yes, in this round if a fixer is sent anyway for 1; otherwise list it. No new sentence is needed.
3. **S3-L3.** Clamp `left` at the bound? Recommendation: optional, one expression; no test.
4. **S3-L5** (pre-existing). Recommendation: put it on the list (`showProjects` ignoring a list read sent before the
   last lock press); not this round.
