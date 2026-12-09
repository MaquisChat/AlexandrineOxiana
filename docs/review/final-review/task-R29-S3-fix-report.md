# Round 29, stage 3 (FR-828 point 4): the fixer's report

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/rehearsal`, branch `r29-s3-lock-waits`. Checked first: head
c8a23b4, branch right, status empty. New head **2a2a5f4**; status empty; nothing pushed.

| Commit | What |
|---|---|
| 4ac8502 | the service: R-F2, R-E; the service tests R-F4, R-F5, R-F6, R-F8; the e2e comment R-F10 |
| 2a2a5f4 | the screen: R-U and its tests |

Logs: `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29/S3-fix-*.log`.
Mutation driver: `S3-fix-mutate.py` and `S3-fix-runmut.sh` in the same folder; the timer probe's text `S3-fix-probe-timer.ts.txt`.

## 1. Each ruling

**R-U: done.** `packages/ui/src/screens/Library.tsx`, the "Lock project" handler: inside `edit`'s function, before the
request, `markLocked(project.id); lockEpoch.current += 1;`, then `await api.projects.lock(project.id);`, then
`readTranscriptions();`. The `locking.current` guard and its `finally` are unchanged. Nothing is marked after the
answer. A failed request goes through `edit` → `fail` as before. No new sentence, no new control, no style. I also
corrected two comments that said `lockEpoch` goes up when a lock "succeeds" (now "is pressed").

**R-F2: done, with one test variant added.** Route: `const at = performance.now();` in the same place as the old
`Date.now()`. `lockSettled`:

```ts
const left = Math.max(0, LOCK_SETTLE_BOUND_MS - (performance.now() - at));
let timer: ReturnType<typeof setTimeout> | undefined;
try {
  const until = Date.now() + left;
  await Promise.race([Promise.all([c.processesEnded(id, until), c.settledFor(id, until)]), new Promise<void>((r) => (timer = setTimeout(r, left)))]);
} catch { /* never … */ } finally {
  clearTimeout(timer);
}
```

The method's comment and the route's comment now say this. The tests are from P1e and P1f, the clock moved 150 ms
into the wait. I added a second moment for each, as `it.each`: the clock moved right after the lock's own steps,
between the route's reading of `at` and the start of the wait. The added moment is the only one that catches "`left`
computed from `Date.now()` again". With the 150 ms moment alone, that mutation passed all 24 tests, because `left` is
read in the same synchronous turn as `at`, before the clock moves. The added moment moves the clock from a spy on
`state.lockEncryptedNow`, which calls the real method and then sets the shift. Mocking `Date.now` works with the
harness (inject, the fake launcher, the engine). The mock is restored in a `finally`.

**R-E: done.** `if (!s.repo.getProject(id).encryption.enabled) return;` right after `if (!c) return;`, outside the
`try`. It cannot throw: the route has already passed `lockEncryptedNow`, which throws synchronously for an unknown
project. A new test locks a plain project through the route while a transcription of it runs.

**R-C: nothing to do.** The constant and its pin test are unchanged.

**R-F4: done.** In K21b, spies are set right before the request: `vi.spyOn(svc.state, "publishState")` and
`vi.spyOn(svc.state, "lockSettled")`. The test asserts that `lockSettled` was called once and that some
`publishState` call has a smaller `invocationCallOrder`. With the mutation, no other `publishState` call falls in that
window, so it fails by assertion (see the table).

**R-F5: done, with one addition.** In `lock-during-change.test.ts`, the two tests that hang under "await
lockEncryptedNow" (R379 at line ~80, R435 a at line ~131) now race the lock against a 4 s timer and assert "the lock
answered within 4 s". The timer's branch also opens the test's own gate (`release()`). Otherwise the held change would
keep the injected request open, and the `afterEach`'s `svc.close()` (which waits for requests in flight) would end the
run by a hook time-out after the assertion. Nothing else in that file changed.

**R-F6: done.** K21b, the close test and the shutdown test assert `{ unlocked: false }`.

**R-F7: done.** The `try { … } catch {}` stays. In the new shape it covers the two engine calls, as before, plus the
`Promise.race` and the creation of the one timer. A missing engine method, as on a stand-in client, throws while the
`Promise.all` array is being built, before the timer exists. The `catch` takes it, and `finally` clears `undefined`.
Nothing leaks and no other path changes.

**R-F8: done.** K21b: `beforeEnd` 2 000 ms, upper bound 3 000, race 6 000. K21e and K21f: under 1 000. Close and
shutdown: upper bound 3 000, race kept at 4 000. The builder's five mutations were run (table below). Each still
fails by assertion. B3 had to be rewritten for the new shape (see the table).

**R-F10: done.** `e2e/whole-channel.spec.ts`: one comment line above the lock step. The scenario was not run; the e2e
typecheck passes.

## 2. New or changed tests: first failure on c8a23b4, time after

Service, `apps/library-service/src/fr825-service-lock.test.ts`. Red logs: `S3-fix-1-service-red.log` (the 150 ms
moments and the plain project) and `S3-fix-11-service-red-clock.log` (all five, with c8a23b4's state.ts and
projects.ts checked out for the run and restored after). Times from `S3-fix-15-final-service-lock.log`.

| Test | First failure on c8a23b4 | Answer after the change |
|---|---|---|
| clock BACK 60 s (150 ms into the wait) | `the answer came within the bound although the clock went back: expected 6306 to be less than 2500` | 2001 ms |
| clock BACK 60 s (between the lock's own steps and the wait) | `… expected 6307 to be less than 2500` | 2002 ms |
| clock FORWARD 60 s (150 ms into the wait) | `the run had settled when the lock answered: expected 0 to be greater than 0` (answered at 302 ms) | 1111 ms, settle at 1111 ms |
| clock FORWARD 60 s (between the steps and the wait) | `the process had exited when the lock answered: expected 0 to be greater than 0` (answered at 7 ms) | 1107 ms, settle at 1107 ms |
| a plain project's lock does not wait; not killed; runs to its end | `expected 2006 to be less than 1000` | 2 ms |
| K21b (R-F4, R-F6, R-F8) | passes on c8a23b4 (it guards against mutations, not a fault of c8a23b4) | 2001 ms |
| close, shutdown (R-F6, R-F8) | pass on c8a23b4 | 2005 ms; 2001 ms (the shutdown ended at 3959 ms) |
| K21e, K21f (R-F8) | pass on c8a23b4 | 1 to 7 ms |

`lock-during-change.test.ts` (R-F5): both changed tests pass on c8a23b4 (they guard against a mutation). Under the
mutation they fail by assertion at 5.1 s and 6.2 s (see the table).

Screen, `packages/ui/src/screens/Library.lockWait.test.tsx` (new). Red log `S3-fix-6-ui-red.log`; times from
`S3-fix-19-final-ui-lockwait.log`.

| Test | First failure on c8a23b4 | Time after |
|---|---|---|
| (1) at the press, before the answer: list gone, unlock form shown, no Lock project | `AssertionError: the unlock form is shown before the answer: expected null not to be null` | 960 ms |
| (2) an unlock while the answer is held succeeds; the late answer does not show it locked | `AssertionError: the unlock form is shown before the answer: expected null not to be null` | 770 ms |
| (3) the running transcriptions are read once, after the answer | passes on c8a23b4 (as today) | 758 ms |
| (4) a second press while the first answer is out sends nothing | fails on c8a23b4, but by `TestingLibraryElementError: Unable to find a label …` (the unlock form never shows), not an assertion. Not required to fail. | 932 ms |
| (5) a failed lock: shown locked, and the existing line "Locking the project could not be done." | `AssertionError: expected null not to be null` (the unlock form is not shown after the failure) | 423 ms |

Note on (2): on c8a23b4 it fails at its first check, because the old screen never shows the unlock form before the
answer. The part about the late answer is pinned by the mutation "markLocked also after the await" (table). That
mutation fails (2) at `the project is shown unlocked after the late answer: expected <input …> to be null`.

## 3. Timing bounds, and why each is safe and still bites

| Test | Bound(s) | Measured | Safe on a slow machine because | Still bites because |
|---|---|---|---|---|
| K21b | ≥ 1 990, < 3 000, race 6 000; `beforeEnd` 2 000 | 2 001 | 1 s for one inject round trip after a timer | B3 (deadline again) gives 4 005; B4 gives "late" at 6 s; R14 (bound shortened) fails ≥ 1 990 |
| close, shutdown | ≥ 1 990, < 3 000, race 4 000 | 2 005; 2 001 | 1 s margin covers the close's work on the same event loop | B4 gives "late"; `{unlocked:true}` caught by the body |
| K21e, K21f | < 1 000 | 1 to 7 | 1 s for a lock with no wait | a wait where none is due takes 2 000 (K21f's process never exits; its spy is the main guard) |
| clock BACK, both moments | ≥ 1 990, < 2 500 (as ruled), race 10 000 | 2 001, 2 002 | the answer follows the wait's own timer by one inject round trip. Unlike close and shutdown, no heavy work runs during the wait: the process has exited at 300 ms, and the run's end is held by a gate until after the answer. 500 ms is the tightest margin here (see section 7). | the failing value is ≥ 6 300 (the settle is held 6 s) |
| clock FORWARD, both moments | answer after exit and settle; < 2 000 | 1 107 to 1 111 | the settle comes about 1.1 s after the request (exit at 300 ms, then 800 ms); about 900 ms to spare | on c8a23b4 the answer comes at 302 ms or 7 ms, before the settle or the exit |
| plain project | < 1 000 | 2 | as K21e | the failing value is 2 000 (the full bound) |
| lock-during-change, both | race 4 000 | a few ms | 4 s for a lock that does not wait | the mutation never answers until the gate opens |
| UI file | testing-library's default `waitFor` (1 s); `flush` = 5 × 20 ms | — | nothing waits on real time; the held answer is released by the test | the assertions are on what is shown, not on time |

## 4. Mutations

Each one applied alone on the committed tree and restored with `git checkout --` after. Rows marked "24" were run
before the "between the steps and the wait" moments were added (26 tests after). The two added tests could only add
catches to those rows; I did not run them again.

| Mutation | Log (`S3-fix-mut-…`) | Result |
|---|---|---|
| B1 route `void state.lockSettled` | B1-fr825-service-lock | ASSERTION, 10 tests (24): K21, K21b, K21c, K21d, second lock, unlock, close, shutdown, clock back, clock forward |
| B2 only `processesEnded` | B2-… | ASSERTION (24): K21c, K21d, clock back (`expected 303 to be ≥ 1990`), clock forward |
| B3 the old sequence with the settle's deadline counted again (`settledFor(id, Date.now() + bound)`) and the own timer removed | B3-… | ASSERTION (24): K21b `expected 4005 to be less than 3000` |
| B3b the same with the own timer kept | B3b-… | NOT caught; harmless: the one timer ends the wait at the bound whatever the engine's deadline |
| B4 bound left out (`60_000 - …`) | B4-… | ASSERTION (24): K21b (late at 6 s), close and shutdown (late at 4 s), clock back (`6312 < 2500`) |
| B5 every project | B5-… | ASSERTION (24): K21c `expected 2002 to be less than 1500` |
| `publishState()` after the wait | M-publish-after-… | ASSERTION (24): K21b `the state was published before the wait began: expected false to be true` |
| `await state.lockEncryptedNow(…)` | M-await-own-steps-lock-during-change; …-fr825-service-lock | ASSERTION in lock-during-change: both tests `the lock answered within 4 s` (5.1 s, 6.2 s; no time-out). The stage file passes (24) |
| `{ unlocked: true }` at the bound | M-true-at-bound-… | ASSERTION (24): K21b, close, shutdown, clock back `expected { unlocked: true } to deeply equal { unlocked: false }` |
| R-E guard removed | M-E-removed-… | ASSERTION (24): plain project `expected 2000 to be less than 1000` |
| R-E guard inverted | M-E-inverted-… | ASSERTION (24): 11 tests (K21, K21b, K21c, K21d, second lock, unlock, close, shutdown, clock back, clock forward, plain project) |
| `left` from `Date.now()` (route `at = Date.now()`, `left` from `Date.now() - at`) | M-left-datenow-… | (26) ASSERTION: clock back between the steps and the wait (`6310 < 2500`) and clock forward between the steps and the wait (`the process had exited …: expected 0`). With 24 tests (150 ms only) NOT caught: 24 passed. That log was overwritten by the second run; the first result is from my run notes |
| `settledFor` started only after `processesEnded` resolved (`c.processesEnded(id, until).then(() => c.settledFor(id, until))`, the own timer kept) | M-sequence-… | (26) ASSERTION: clock forward 150 ms `the run had settled when the lock answered: expected 0` |
| the one timer not cleared | M-timer-not-cleared-…; probe S3-fix-13, S3-fix-14 | NOT caught by the stage file (26 passed). Checked with a temporary probe test, appended to the stage file and removed by checkout. It spies on `setTimeout` and `clearTimeout`, records every timer of 1 to 2 s set during a lock whose process exits at 300 ms, and lists those neither fired nor cleared after the answer. At HEAD: 0 left (the two engine timers and the route's own, each about 1 994 ms, all cleared). With the mutation: 1 left, `{"ms":1993.8,"fired":false,"cleared":false}`. Harm: one timer of at most 2 s kept alive, nothing else |
| UI: `markLocked` moved back after the await | U-marklocked-after-Library.lockWait; …-Library | ASSERTION: (1), (2), (5); (4) by a testing-library "unable to find" error. Library.test.tsx passes 79 |
| UI: `markLocked` also after the await (extra) | U-marklocked-also-after-… | ASSERTION: (2) `the project is shown unlocked after the late answer` |
| UI: `lockEpoch` not raised | U-epoch-not-raised-… | new file passes 5; ASSERTION in Library.test.tsx: "a read sent before a lock brings no line back when the lock's own read fails (R28 second rulings, T-c)" `expected <span></span> to be null` |
| UI: `readTranscriptions()` before the await | U-read-before-await-… | ASSERTION: (3) `nothing is read before the answer: expected 2 to be 1`; (2) through `waitFor` `expected 2 to be 3`; Library.test.tsx "goes at once after a successful lock" |
| UI: the second-press guard removed (extra) | U-guard-removed-… | ASSERTION: (4) `expected 2 to be 1` |

None was caught only by a time-out. No test failed by a time-out in any run, so none needed a second run.

## 5. Final runs (each a single command, foreground, nice 10)

| Run | Result | Log |
|---|---|---|
| service `src/fr825-service-lock.test.ts` | 26 passed, 65.5 s | S3-fix-15-final-service-lock.log |
| service `src/lock-during-change.test.ts` | 3 passed, 11.7 s | S3-fix-16-final-lock-during-change.log |
| service `src/transcription-jobs.test.ts` | 45 passed, 54.7 s | S3-fix-17-final-transcription-jobs.log |
| service `src/library-gone.test.ts` | 35 passed, 39.5 s | S3-fix-18-final-library-gone.log |
| ui `src/screens/Library.lockWait.test.tsx` | 5 passed, 7.6 s | S3-fix-19-final-ui-lockwait.log |
| ui `src/screens/Library.test.tsx` | 79 passed, 41.9 s | S3-fix-20-final-ui-library.log |
| ui `src/screens/Library.firstReads.test.tsx` | 18 passed, 26.2 s | S3-fix-21-final-ui-firstreads.log |
| typecheck apps/library-service | exit 0 | S3-fix-22-final-typecheck-service.log |
| typecheck packages/ui | exit 0 | S3-fix-23-final-typecheck-ui.log |
| typecheck e2e | exit 0 | S3-fix-24-final-typecheck-e2e.log |

The UI lints were not run: no style was touched. The UI test logs carry MSW's stderr notes about an unhandled
`GET /zotero/sync`. The reviewer's UI probe shows the same notes (`S3-rev-4-probe-ui.log`); they do not fail a test.

At the end: `git status --short` is empty. No process of mine is left. The only vitest processes running belonged to
another worktree (kg-22), checked by their working folder.

## 6. Met outside the rulings (described, not mended)

1. **A second press of "Lock project" after an unlock made during the wait is silently ignored.** With R-U the unlock
   form shows at the press, so this is now easy to reach. The person presses Lock, unlocks at once (within the up to
   2 s the answer is out), and presses Lock again. The `locking.current` guard drops that press without a word. The
   project stays unlocked in the service and on screen, and the button is still shown. A person sees it is not locked,
   but the lock they asked for was not done. This is "as today", and test (4) pins it as ruled. The coordinator may
   want the guard to admit a press made after an unlock, or the press to be queued.
2. **A failed lock (R-U, the safe direction)** leaves the screen locked while the service may still hold the key, for
   example after a 500. Unlocking again with the passphrase works. As ruled.
3. **K21e's "a worker client and no job" half** guards only against a fixed delay: with no job there is nothing to
   wait for, so a wrong wait adds nothing there. Not in scope.

## 7. What I am unsure of

- The clock-back bound of 2 500 ms (ruled) leaves 500 ms over the bound for one inject round trip. That is less
  margin than K21b's. In this test nothing heavy runs on the loop during the wait, but a machine stalled for over
  500 ms could fail it. If it ever flakes, 3 000 would still bite: the failing value is ≥ 6 300.
- The "between the steps and the wait" moment hangs on a spy of `lockEncryptedNow` on the state instance. It relies
  on the route calling `state.lockEncryptedNow` through that same object, as K21f's spy on `lockSettled` already
  does. If the route ever called it some other way, the spy would not run, the clock would not move, and the two
  variants would pass without testing anything. They would still have to pass their other checks.
- The `until` the engine is given is `Date.now() + left`, a float. `allUntil` then computes `untilMs - Date.now()`,
  which equals `left` within the same synchronous turn. This holds because `Promise.all` calls both engine methods
  synchronously, one after the other. I checked it in the probe: both engine timers at about 1 994 ms, the same as
  the route's own.

## 8. Where the second look should attack first

1. `lockSettled`'s single timer and the try/finally: a timer not cleared is caught by no committed test, only by my
   probe (section 4).
2. The clock tests: whether each of the two moments catches what it claims (the 150 ms moment: a sequence that
   starts `settledFor` late; the steps moment: `left` from the wall clock). Also whether `Date.now` mocking hides a
   path.
3. The R-E guard's position (outside the `try`) and whether any caller can reach `lockSettled` for an unknown id.
4. The UI: test (2) on c8a23b4 fails at its first check; the late-answer check is pinned only by the "also after"
   mutation. Then test (4)'s path (unlock during the wait, press again), and section 6, point 1.
5. `lock-during-change.test.ts`: the timer branch opens the gate. Check that this cannot make a slow but correct lock
   pass for a wrong reason: it can only turn a "late" into an assertion failure, because the race has already chosen
   "late" when it fires.

## Follow-up rulings (R-U2, R-E2, R-F2b, R-F2c)

New head: **3c4c6cd**, one commit on top of 2a2a5f4. Status is empty; nothing was pushed.

**R-U2: done.** In `packages/ui/src/screens/Library.tsx`, removed the `locking` ref and its comment, the two guard
lines, and the `try { … } finally { locking.current = false; }` wrapper. Inside `edit`, the statements keep their
order: `markLocked`, `lockEpoch.current += 1`, `await api.projects.lock`, `readTranscriptions()`. The handler's
comment now says every press locks. Nothing else in `packages/ui/src` read `locking` (grep). Test (4) of
`Library.lockWait.test.tsx` is replaced, and it now checks four things in order:

- After an unlock made while the first answer is held, a second press sends a second request: `locks` is 2 before
  anything is released.
- At that press the screen shows locked: the unlock form is shown, the list is gone, and "Lock project" is not
  shown.
- Both answers arrive, after which the running transcriptions are read twice. The screen is still locked and shows
  no alert.
- One more unlock shows the project unlocked, with the list and "Lock project", and `locks` is still 2.

First failure on 2a2a5f4: `AssertionError: a second lock request is sent before anything is answered: expected 1 to
be 2` (`S3-fix-25-ui-red-u2.log`). The existing "a double click on Lock project sends one request" in
Library.test.tsx still passes: the second click of a double click reaches a button that is already gone.

**R-E2: done.** In `lockSettled`, `if (!s.repo.getProject(id).encryption.enabled) return;` is now the first statement
inside the `try`. The `let timer` and the "no worker client" return stay before it, and the catch's comment says an
unknown project lands there too. `getProject` does throw for an unknown id, so no spy was needed. Test: `lockSettled`
called on a session with a worker client and the id "no-such-project" resolves, in under 1 000 ms. First failure on
2a2a5f4: `AssertionError: expected 'rejected: NotFoundError: Project no-s…' to be 'resolved'`
(`S3-fix-26-service-red-e2.log`).

**R-F2b: done.** Both clock-back tests now have the upper limit `LOCK_CANCEL_BOUND_MS + 1_000` (3 000 ms). Measured
2 001 and 2 000 ms. With c8a23b4's product code they fail at `expected 6311 to be less than 3000` and `6309`.

**R-F2c: done, stable.** A committed test in the stage file: a lock whose process exits 300 ms after its kill, so the
answer comes at about 307 ms.
- A spy wraps `state.lockSettled` and sets a flag only while its synchronous part runs. Spies on the global
  `setTimeout` and `clearTimeout` record each timer created while that flag is set, and every handle cleared.
- After the answer, the test asserts at least one such timer of 1 ms to `LOCK_SETTLE_BOUND_MS` (there are 3: the
  route's own and the engine's two waits). It also asserts none of them is uncleared.
- The three spies are restored in a `finally`.

Why it is stable: it counts only timers created inside `lockSettled`'s synchronous part, so no timer of Fastify, the
fake process or the engine's polling is counted. All three are cleared before `lockSettled`'s promise resolves:
`allUntil` clears in its `.finally`, which runs before its promise settles, and the route's own timer is cleared in
`lockSettled`'s `finally`. So the result does not depend on time. The only timed check is "answer under 1 500 ms",
measured at about 307 ms. At 2a2a5f4 the test passes, because the code already clears its timers. Its failure is
shown under the mutation (below).

### Mutations (each alone, restored with git checkout)

| Mutation | Log (`S3-fix-mut-…`) | Result |
|---|---|---|
| R-U2's guard put back (2a2a5f4's Library.tsx) | U2-guard-back-Library.lockWait | ASSERTION: (4) `a second lock request is sent before anything is answered: expected 1 to be 2` |
| `markLocked` after the await | U2-marklocked-after-Library.lockWait | ASSERTION: (1) and (2) `the unlock form is shown before the answer: expected null not to be null`, (5). Test (4) fails by a testing-library "unable to find" error. |
| `markLocked` before and after the await | U2-marklocked-also-after-Library.lockWait | ASSERTION: (2) `the project is shown unlocked after the late answer: expected <input …> to be null` |
| R-E's guard back outside the `try` | E2-guard-outside-fr825-service-lock | ASSERTION: the unknown-id test `expected 'rejected: NotFoundError: …' to be 'resolved'` |
| the one timer not cleared | M-timer-not-cleared-fr825-service-lock | ASSERTION (now caught): `every timer lockSettled set was cleared by the answer: expected [ 1997.63… ] to deeply equal []` |
| c8a23b4's `lockSettled` and route put back (checkout of both files), against the 3 000 limit | old-lockSettled-3000-fr825-service-lock | ASSERTION: clock back `6311` and `6309 to be less than 3000`; the clock-forward and plain-project tests fail too |

None was missed, and none was caught only by a time-out.

### Final runs

| Run | Result | Log |
|---|---|---|
| service `src/fr825-service-lock.test.ts` | 28 passed, 71.5 s | S3-fix-29-final2-service-lock.log |
| service `src/lock-during-change.test.ts` | 3 passed | S3-fix-30-final2-lock-during-change.log |
| ui `src/screens/Library.lockWait.test.tsx` | 5 passed | S3-fix-31-final2-ui-lockwait.log |
| ui `src/screens/Library.test.tsx` | 79 passed | S3-fix-32-final2-ui-library.log |
| ui `src/screens/Library.firstReads.test.tsx` | 18 passed | S3-fix-33-final2-ui-firstreads.log |
| typecheck apps/library-service | exit 0 | S3-fix-34-final2-typecheck-service.log |
| typecheck packages/ui | exit 0 | S3-fix-35-final2-typecheck-ui.log |

Status `--short` is empty, and no process of mine is left.

## Rulings after the second look (R-L1, R-L2, R-L3, R-U3, R-L6)

Checked first: head 3c4c6cd, status empty. New head: **67ac98f**, one commit on top of 3c4c6cd. Status is empty;
nothing was pushed.

**R-L1: done.** Probe E1 is now a test in `Library.lockWait.test.tsx`: "a running-transcriptions read sent when the
screen opens and answered during the lock's wait, listing the locked project's run, shows no line, also when the lock's
own read fails". The read sent at the screen's opening is held, then answered after the press with a run of p2. The
lock's own read after the answer fails (500). The test asserts that no "Transcribing recordings" line shows during the
wait or after the answer. It passes at HEAD. With `lockEpoch.current += 1` moved after the await it fails by assertion:
`no line from the earlier read during the wait: expected <span></span> to be null`.

**R-L2: done.** Probe P6 is now a test in the stage file: "the wait's own timer holds the bound". A helper
`engineWaitsNever()` makes the session's worker client's `processesEnded` and `settledFor` never resolve, through spies
restored in a `finally`. The lock answers `{ unlocked: false }` in at least 1 990 ms and under 3 000 ms; measured
2 001 ms. With the timer at `left * 2` it fails by assertion: `expected 3999 to be less than 3000`. The timer test's
title and message now say what is counted: "the timers set in lockSettled (its own and the engine's two waits')".

**R-L3: done.** In `state.ts`, `const left = Math.min(LOCK_SETTLE_BOUND_MS, Math.max(0, LOCK_SETTLE_BOUND_MS -
(performance.now() - at)));`. The method's comment says that `left` is never more than the bound. Test: "the time left
is never more than the bound". Both engine waits never resolve, and `lockSettled` is called with `performance.now() +
60_000`. It is raced against a 4-second timer, which is cleared in a `finally`. The test asserts "resolved" and a time
under 3 000 ms; measured 2 004 ms. First failure at 3c4c6cd: `AssertionError: expected 'late' to be 'resolved'`
(`S3-fix-36-service-red-l3.log`).

**R-U3: done.** In the "Lock project" handler, `const pressed = lockEpoch.current;` is taken after the raise. The
request is wrapped in `try { await api.projects.lock(...) } catch (err) { … throw err; }`. The catch does three things:
- It reads the project list again with `api.projects.list()`. This is the read `reloadProjects` makes.
- When `pressed === lockEpoch.current && mounted.current`, it shows the answer with `showProjects(list)`. A failure of
  the read is swallowed (`() => {}`).
- It rethrows, so `edit`'s existing failure line shows as before.

When the service's list says the project is unlocked, `locked` turns false, because `markLocked` had already taken the
id out of `unlockedHere`. The screen's own effects then read the sources and collections again. No sentence or control
was added. The handler's comment says the screen follows the service's list after a failed lock.

I did not call `reloadProjects` itself, because it has no epoch check. That is why I answer the coordinator's question
with "yes, it can":
- Press 1 fails, and the list read goes out. While it is out the person unlocks with the form and presses
  "Lock project" again (press 2).
- If that read's answer was made while the service still held the key, it says "unlocked".
- Shown without a check, it would turn `locked` false: press 2's lock would be undone on screen while the service has
  the project locked.

So the answer is dropped when a lock was pressed after the read was sent: `pressed === lockEpoch.current`, as the
running-transcriptions read does. Test (5d) covers it. With the check removed (mutation U3-no-epoch-check) it fails by
assertion: `the late list read does not undo the second lock: expected null not to be null`. Before R-U3, no read was
made after a failed lock, so there was nothing to drop.

Test (5) is replaced by (5a), (5b), (5c), plus (5d) for the check above. The stand-in service now models p2's lock
state: an unlock unlocks it; a lock locks it on arrival, or on failure only with `lockedOnFailure`. The list answers
with that state. After a failed lock, the list reads can fail (`listFails`) or be held (`holdList`), and a held answer
is made when the read arrives.
- **(5a)** The lock answers 500 and the service still holds the key. The screen shows "Locking the project could not
  be done.", the project's sources again, and "Lock project", with no passphrase typed (unlocks still 1). A press then
  sends a second lock. First failure at 3c4c6cd: `AssertionError: the project's sources are shown again: expected null
  not to be null` (`S3-fix-37-ui-red-u3.log`).
- **(5b)** The lock fails but the service locked. After the list read, the screen stays locked: the form is shown, the
  list is gone, there is no "Lock project", and the failure line shows. At 3c4c6cd it fails at `expected +0 to be 1`,
  because no list read was made.
- **(5c)** The lock fails and the list read fails too. The screen stays locked, with only the failure line, and nothing
  is thrown unhandled. At 3c4c6cd it fails as (5b).
- **(5d)** As above. At 3c4c6cd it fails as (5b).

**R-L6: done.**
- K21b now also spies on `lockEncryptedNow` and asserts that the call just before `lockSettled`'s is `publishState`
  (`toContain(waitBegan - 1)`) and the one before that is the lock's own steps (`waitBegan - 2`). With `publishState()`
  moved after the wait it fails: `the call just before the wait is publishState: expected [ 3 ] to include 1`.
- In `lock-during-change.test.ts`, each 4-second timer is kept in `late` and cleared right after the race.

### Mutations (each alone, restored with git checkout)

| Mutation | Log (`S3-fix-mut-…`) | Result |
|---|---|---|
| `lockEpoch` raised after the await | L-epoch-after-await-Library.lockWait | ASSERTION: the E1 test `no line from the earlier read during the wait` |
| the own timer at `left * 2` | L-timer-double-fr825-service-lock | ASSERTION: own-timer test `expected 3999 to be less than 3000`; future-`at` test `expected 4001.2 to be less than 3000` |
| the clamp's `Math.min` removed | L-no-min-fr825-service-lock | ASSERTION: future-`at` test `expected 'late' to be 'resolved'` |
| R-U3's read removed | U3-read-removed-Library.lockWait | ASSERTION: (5a) `the project's sources are shown again`; (5b), (5c) and (5d) `expected +0 to be 1` |
| R-U3's read after a successful lock only | U3-read-on-success-only-Library.lockWait | ASSERTION: the same four |
| R-U3's epoch check removed (extra) | U3-no-epoch-check-Library.lockWait | ASSERTION: (5d) `the late list read does not undo the second lock` |
| `publishState()` after the wait | M-publish-after-fr825-service-lock | ASSERTION: K21b `the call just before the wait is publishState: expected [ 3 ] to include 1` |
| `markLocked` after the await | U3-marklocked-after-Library.lockWait | ASSERTION: (1), (2), (5b), (5c); (4) and (5d) by a testing-library "unable to find" error |
| the old `locking` guard put back | U3-guard-back-Library.lockWait | ASSERTION: (4) `a second lock request is sent before anything is answered: expected 1 to be 2` |
| R-E's guard outside the `try` | E2-guard-outside-fr825-service-lock | ASSERTION: the unknown-id test `expected 'rejected: NotFoundError: …' to be 'resolved'` |
| the timer not cleared | M-timer-not-cleared-fr825-service-lock (run 2); run 1 kept as …-run1.log | ASSERTION: the timer test `every timer lockSettled set was cleared by the answer: expected [ 1996.6 ] to deeply equal []` |

None was missed. One time-out in a mutation run: in the first run of "timer not cleared", test 3f (an OCR and a
viewing copy run again at the unlock) failed by `Test timed out in 60000ms`. Rules say to run it once more. In the
second run 3f passed and only the timer test failed, by assertion. 3f passed in every other run, including all the
final runs.

### Final runs

| Run | Result | Log |
|---|---|---|
| service `src/fr825-service-lock.test.ts` | 30 passed, 80.1 s | S3-fix-42-final3-service-lock.log |
| service `src/lock-during-change.test.ts` | 3 passed | S3-fix-43-final3-lock-during-change.log |
| service `src/transcription-jobs.test.ts` | 45 passed | S3-fix-44-final3-transcription-jobs.log |
| ui `src/screens/Library.lockWait.test.tsx` | 9 passed | S3-fix-45-final3-ui-lockwait.log |
| ui `src/screens/Library.test.tsx` | 79 passed | S3-fix-46-final3-ui-library.log |
| ui `src/screens/Library.firstReads.test.tsx` | 18 passed | S3-fix-47-final3-ui-firstreads.log |
| typecheck apps/library-service | exit 0 | S3-fix-48-final3-typecheck-service.log |
| typecheck packages/ui | exit 0 | S3-fix-49-final3-typecheck-ui.log |

S3-L5 was not touched, as ruled. Status `--short` is empty, and no process of mine is left.
