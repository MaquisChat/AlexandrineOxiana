# Round 29, stage 3 (FR-828 point 4): the lock route waits — adversarial review

**Verdict: NOT READY.** The service change is built as the design says and its own guards hold, but three product faults
remain: the Library screen does not read "locked" until the answer (so for up to 2 s it keeps showing the decrypted
project, and an unlock made in that time is undone on screen by the late answer); a change of the machine's clock during
the wait breaks the bound both ways; and a lock of a plain project through the API now waits up to 2 s for nothing. Two
design points have no test (the state published before the wait; the lock's own steps not awaited).

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/rehearsal`, branch `r29-s3-lock-waits`. Checked first: HEAD
c8a23b4, status empty. At the end: HEAD c8a23b4, status empty, my two probe files removed (copies in the scratch
folder). Logs and probe copies: `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29/S3-rev-*`.

## 1. Is stage 3 built as the design and the owner's decision say?

| Point | Holds? | Evidence |
|---|---|---|
| Only the four named files change | yes | `git diff --stat 696de67..HEAD`: state.ts (+24), routes/projects.ts (+6), fr825-service-lock.test.ts, e2e/whole-channel.spec.ts |
| Nothing in packages/library changes | yes | same diff |
| No sentence a person sees added or changed | yes | product changes are code and comments only; the e2e change adds a scenario and a comment line |
| `at` taken first, before the lock's own steps | yes | projects.ts: `const at = Date.now()` right after `projectParam`, before `lockEncryptedNow` |
| The lock's own steps and `publishState()` not delayed by anything awaited | yes | `void state.lockEncryptedNow(...)`, then `publishState()`, then the one `await` |
| ONE deadline `at + 2000` for both waits | yes, in code | `until` computed once; both engine waits take it. But see S3-F2: each engine wait turns it into a timer from the clock at its own start |
| Only this project's work | yes | engine filters `own` and `runs` by `projectId`; K21c; probe P1c |
| Every job kind, including a job waiting for the transcription slot | yes | `runs` is filled in `run()` before the slot is asked for; probe P1d: the lock of a project whose job waits at the slot answers 502 ms, after its run settled at 501 ms |
| At once without a worker client | yes | K21e (2 ms) |
| The folder-gone lock does not wait | yes | `lockWhileGone` returns before; K21f |
| Never fails | yes | probes P2a, P2b; the engine waits never reject; see S3-F7 for what the `catch` can hide |
| The same answer `{ unlocked: false }` | yes | but not asserted at the bound (S3-F6) |
| D.2 step 4: "the screens read 'locked' at once" | **no** | the Library screen reads lock state only from the answer and from refused reads, not from the published state (S3-F1) |

## 2. Findings

### S3-F1 — Important — product code (packages/ui) — the screen shows the project unlocked during the wait, and a late answer can show locked a project the service has unlocked

What: `packages/ui/src/screens/Library.tsx` decides `locked` from its own `projects` list and `unlockedHere`
(line 309). The `library.state` frame carries no project's lock state, so `publishState()` changes nothing there.
The "Lock project" handler (lines 935-946) awaits `api.projects.lock` and only then calls `markLocked`. So:

- U1: for the whole wait (up to 2 s; before this stage a few ms) the screen keeps showing the project as unlocked: the
  decrypted sources and collections stay on screen, "Lock project" stays shown and enabled, nothing says it is busy (a
  second press is silently ignored by `locking.current`). Design D.2 step 4 assumes every screen reads "locked" at once;
  on this screen that is not true.
- U2: any read or edit refused during the wait (423 PROJECT_LOCKED) runs `markLocked` through `fail`, which shows
  UnlockProject. If the person unlocks there before the lock's answer arrives (the service accepts that unlock: the
  builder's unlock test and my P4a), the late answer then runs `markLocked(project.id)`: the screen shows the project
  locked while the service has it unlocked. Recoverable (the person unlocks again), never the unsafe direction, but a
  wrong lock state on screen. Also, after such an unlock, "Lock project" presses are ignored until the first answer comes.

Evidence: `S3-rev-zz-probe-s3-lock-ui.test.tsx`, log `S3-rev-4-probe-ui.log`: U1 `{"lockButton":true,
"lockButtonDisabled":false,"decryptedTitleShown":true,"unlockForm":false}`; U2 "service unlocked true; screen shows the
project locked true" (the probe's last assertion fails on purpose, showing the wrong state).

Fix (question U): see the recommendation below. Needs product code in packages/ui and a UI test with a held lock
answer. No new sentence is needed.

### S3-F2 — Important — product code (service) — a clock change during the wait breaks the bound both ways

What: `lockSettled` passes the absolute `until` (a `Date.now()` time) to `processesEnded` and then to `settledFor`;
each engine call (`allUntil`, worker-client.ts:277) sets its timer from `untilMs - Date.now()` read at ITS OWN start. The
timer itself is monotonic, but `settledFor` starts only after `processesEnded` has resolved, and reads the clock again.

- Clock set back 60 s after the process exited and before the run settled: the answer came after 6308 ms (bound
  2000): it waited for the settle, which in the probe came at 6 s, and would have waited up to 60 s more if the settle
  had not come (probe P1e, `S3-rev-1-probes.log`).
- Clock set forward 60 s: the answer came at 303 ms, before the run had settled (it settled about 950 ms after the
  request; probe P1f, same log: "the run settled not yet" at the answer). The processes were dead, so nothing plain was
  exposed, but the guarantee "its jobs have settled" did not hold.

Reachable: a person or the system setting the clock (a time-zone change does not count; a manual change or an NTP step
does) inside a 2-second window in which a run's settle is late. Rare, but the bound is the owner's promise.

Fix: in `lockSettled`, read the clock once: `const left = Math.max(0, at + LOCK_SETTLE_BOUND_MS - Date.now())`; race the
whole sequence (`processesEnded` then `settledFor`, each given a deadline far away or the same `until`) against ONE
`setTimeout(left)`, cleared in a `finally`. Service code only; nothing in packages/library. Test: probes P1e and P1f as
service tests (Date.now mocked, a settle delayed by `runSeams.beforeEnd`): answer under 2.1 s with the clock set back;
answer after the settle with the clock set forward.

### S3-F3 — Minor — product code (service) — a plain project's lock through the API waits up to 2 s for nothing

What: a lock of a project that is not encrypted cuts nothing (`lockProject` aborts the lock stop only for an encrypted
project, and `lockEncryptedNow` stops nothing for a plain one), yet `lockSettled` waits for its running jobs.
Evidence: probe P3: the plain project's lock answered `200 {"unlocked":false}` after 2012 ms; its process was not
killed and had not exited (`S3-rev-1-probes.log`). With the guard of question E applied as a mutation (R15) the same
probe answers after 3 ms (`S3-rev-mut-R15-probeP3.log`) and the stage's own file still passes 21 of 21
(`S3-rev-mut-R15.log`).
Who can send it: nothing in the app. The screen shows "Lock project" only for an encrypted project (line 931); the
command line has no lock command and works on the engine directly; the browser extension does not call the route. Only a
script against the local API with the token (and tests). So Minor, but the guard costs one line and no test pins either
behaviour today (R15 passes everything). Fix and test: question E.

### S3-F4 — Important — tests only — "the state is published before the wait" has no test

Mutation R3 (`publishState()` moved after the wait) passes all 21 tests (`S3-rev-mut-R3.log`). What it changes today is
small (the `library.state` frame carries notices and warnings, not the lock state, S3-F1), but it is a step of D.2 and
of the route's comment, and a guard with no test. Test: in K21b (the answer at the bound), record the call order:
`vi.spyOn(svc.state, "publishState")` and `vi.spyOn(svc.state, "lockSettled")`, and assert that `publishState` was called
(by the lock) before `lockSettled` (invocationCallOrder), or that a `library.state` event reached a subscriber before the
answer.

### S3-F5 — Important — tests only — awaiting the lock's own steps is caught only by a time-out in another file

Mutation R5 (`await state.lockEncryptedNow(...)` instead of `void`) passes the stage's file 21 of 21
(`S3-rev-mut-R5.log`). It makes the answer also wait for the key's wipe, which waits for a change being saved (R379):
without any bound. The existing `lock-during-change.test.ts` catches it only by TIME-OUT (two tests, 60 s each;
`S3-rev-mut-R5-lock-during-change.log`, the same file passes 3 of 3 at HEAD in 9.8 s, `S3-rev-9-lock-during-change.log`).
Test: in lock-during-change.test.ts's first test, race the lock against a 4-second timer and assert "answered within
4 s" (an assertion), as K21b does.

### S3-F6 — Minor — tests only — the answer is not asserted at the bound

Mutation R13 (the route answers `{ unlocked: true }` when the wait reached the bound) passes 21 of 21
(`S3-rev-mut-R13.log`): K21b, the close test and the shutdown test check the status only. Add
`expect(json).toEqual({ unlocked: false })` to K21b (and the close and shutdown tests).

### S3-F7 — Minor — product code (optional) — the empty `catch` in `lockSettled`

In the product the client is always a `WorkerClient`, and both waits never reject (`allUntil` returns
`Promise.race(...).finally(...)` over `allSettled`), so the `catch` can only catch a `TypeError` from a missing method.
It can hide a regression silently: mutation R10 (the early return for "no worker client" removed) passes 21 of 21
because the resulting `TypeError` is swallowed (`S3-rev-mut-R10.log`); a renamed engine method would likewise turn the
wait off without a sound (K21 would then fail, so it is guarded by tests). Nothing a person should hear of is swallowed
in the product today. Option: replace the `catch` by `if (typeof c.processesEnded !== "function") return;` so a real
fault would reach the route's error handler; or keep it and leave it as is. No test needed beyond K21.

### S3-F8 — Minor — tests only — timing bounds at risk on a slow, loaded build machine

See the table in section 5: K21b's, the close test's and the shutdown test's upper bound 2500 ms (500 ms margin, and in
the close and shutdown tests the close runs heavy work on the same event loop during the wait); K21e's and K21f's 200 ms.
Proposed bounds there keep every mutation biting.

### S3-F9 — Minor — report — the shell's grace is 95 s, not about 5 s

`apps/desktop/src-tauri/src/lib.rs:47`: `SHUTDOWN_GRACE = 95 s` (the service's own `FORCE_EXIT_MS` is 90 s,
apps/library-service/src/main.ts:66). Measured worst case (a helper that never exits, a lock sent 5 ms before the quit):
the quit ended 4013 ms after it began at c8a23b4 (probe P4b, `S3-rev-1-probes.log`) and 4006 ms with the route not
awaiting, which is the route of 696de67 (`S3-rev-mut-B1-probeP4b.log`). The lock's wait overlaps the close's own 2-second
wait for the exits, so the quit is not longer than before, and far inside the grace. Nothing is killed by the shell
here. (The closing window, closing.rs `AFTER` = 2 s, may show in this worst case, as it already could at 696de67; no new
sentence.)

### S3-F10 — Minor — tests only — the end-to-end scenario does not catch a route that does not await

Stable: 3 runs, 3 passed (8.5 s, 8.3 s, 8.3 s; `S3-rev-e2e-1.log` to `-3.log`). Nothing left behind: each run wrote
`reports/playwright-app.json` (the folder was empty before my first run), removed by me by name after each; two
`chrome-headless` zombies after each run were reaped by the system within seconds; no Playwright, Chromium, worker or
helper process left. It passes under M4 too (the builder's `S3-13-e2e-mut-M4.log`): a SIGKILLed fake is reaped before
the answer reaches the test. A stronger end-to-end assertion would need a helper that is slow to exit after SIGKILL,
which a real process cannot imitate without a test seam in the launcher; that is not worth it. K21 (and K21b) is the
right guard; the scenario should say so in a comment ("this scenario passes also when the route does not wait; K21 in
fr825-service-lock.test.ts is the guard").

### Checked and found sound (no finding)

- P1a: a helper that never exits AND an OCR of the same project whose run never settles: answered at 2004 ms; the
  timer count back to where it was; no rejection.
- P1b: a deadline already past when `lockSettled` begins: resolves in 3 ms.
- P1c: ten encrypted projects locked in the same turn, every settle delayed 5 s (nine of the jobs waiting at the slot):
  each answered 2009 to 2028 ms, all ten in 2028 ms (not 20 s).
- P2a: the caller closes the connection during the wait: the client gets "socket hang up", the service finishes the wait,
  no unhandled rejection, no timer left, the project locked, the next request answered 200.
- P2b: the session's worker client closed during the wait: the lock answered 200 at the process's exit (1006 ms).
- P4a: lock, unlock, lock, unlock 40 ms apart during the wait: answers 200, 423 (the first unlock overtaken by the second
  lock, R435 a, as designed), 200, 200; the project ends unlocked; two processes in all; the transcript stored once (its
  two versions); nothing plain left.
- The builder's second-lock, unlock, close and shutdown tests pass and show what they say.
- Project deletion during the wait: there is no route that deletes a project; `lockSettled` does not touch the
  repository, so nothing there can throw.
- `allUntil` clears its timer in `finally` on both paths; `processesEnded`'s entries leave `own` at the exit.

## 3. Mutations (each alone on HEAD, the whole stage file `src/fr825-service-lock.test.ts`, restored after)

| # | Mutation | Log | Result |
|---|---|---|---|
| B1 | route `void state.lockSettled(...)` (M4) | S3-rev-mut-B1.log | caught by ASSERTION: K21, K21b, K21c, K21d, second lock, unlock, close, shutdown (8) |
| B2 | only `processesEnded` | S3-rev-mut-B2.log | caught by assertion: K21c, K21d |
| B3 | deadline counted again for the settle | S3-rev-mut-B3.log | caught by assertion: K21b (3008 < 2500) |
| B4 | bound left out (`at + 60_000`) | S3-rev-mut-B4.log | caught by assertion: K21b, close, shutdown (their 4 s races) |
| B5 | every project | S3-rev-mut-B5.log | caught by assertion: K21c (2003 < 1500) |
| R1 | `at` taken after `lockEncryptedNow` | S3-rev-mut-R1.log | NOT caught; harmless (moves the deadline by the synchronous steps' time, microseconds to a few ms) |
| R2 | `at` taken inside `lockSettled` | S3-rev-mut-R2.log | NOT caught; harmless for the same reason (the route awaits nothing before it) |
| R3 | `publishState()` after the wait | S3-rev-mut-R3.log | **NOT caught** (S3-F4) |
| R4 | `lockSettled` awaited before `lockEncryptedNow` | S3-rev-mut-R4.log | caught by assertion: K21, K21c, K21d, second lock, unlock |
| R5 | `await state.lockEncryptedNow(...)` | S3-rev-mut-R5.log; S3-rev-mut-R5-lock-during-change.log | **NOT caught** by the stage file; caught in lock-during-change.test.ts by TIME-OUT only (S3-F5) |
| R6 | the wait added to the folder-gone branch | S3-rev-mut-R6.log | caught by assertion: K21f (the spy) |
| R7 | `settledFor` before `processesEnded` | S3-rev-mut-R7.log | NOT caught; harmless: both still run, one after the other, to the same deadline |
| R8 | both in `Promise.all` | S3-rev-mut-R8.log | NOT caught; harmless: same deadline, both awaited |
| R9 | the `try/catch` removed | S3-rev-mut-R9.log | NOT caught; harmless in the product (neither wait rejects) |
| R10 | the early return without a client removed | S3-rev-mut-R10.log | NOT caught; harmless only because the `catch` swallows the TypeError (S3-F7) |
| R11 | bound doubled | S3-rev-mut-R11.log | caught by assertion: K21b, close, shutdown |
| R12 | the wait skipped when the project is encrypted | S3-rev-mut-R12.log | caught by assertion: 8 tests |
| R13 | `{ unlocked: true }` after reaching the bound | S3-rev-mut-R13.log | **NOT caught** (S3-F6) |
| R14 | bound shortened by 400 ms | S3-rev-mut-R14.log | caught by assertion: K21b, close, shutdown (1602 >= 1990) |
| R15 | (question E's guard, not a fault) the wait skipped for a plain project | S3-rev-mut-R15.log; S3-rev-mut-R15-probeP3.log | passes 21/21: no test pins the plain project either way; probe P3 then 3 ms |

Mutation driver: `S3-rev-mutate.py` and `S3-rev-runmut.sh` in the scratch folder. After every run `git checkout --` of
the two product files; status showed only my probe files.

## 4. Lock paths that do not go through the route (none waits)

| Path | Where | Waits? | What a person is told, and when |
|---|---|---|---|
| The library's folder goes: every encrypted project not kept is locked | state.ts:2463 `lockEncryptedNow(s, id, "gone")` | no | the `folderGone` frame (`projectsLocked`) at once, before the work has stopped; the session's work is then stopped as a close does (the client's close waits up to 2 s for exits) |
| The time for kept keys runs out | state.ts:2745 via `keysTimeUp` → `lockKeptKeys` | no | `projectsLocked` at once |
| A lock asked while the folder is gone | state.ts:2790 `lockWhileGone` (route answers `{unlocked:false}` at once) | no | the route's answer, at once (K21f) |
| A lock asked during the reopen (no session) | state.ts:2771 `run.repo.lockProject` | no | the route's answer, at once |
| The reopen superseded, or its time up | state.ts:2692 `lockCarried` | no | `projectsLocked` (carriedTimeUp) at once |
| The library's close (first step) | state.ts `closeLibrary` → `lockKeptKeys` | no for the lock; the close itself kills the processes and waits up to 2 s for their exits before it answers | the close's answer after that |
| The service's shutdown | `shutdown` → `closeLibrary` | as the close | — |
| Command line | none: no lock command (apps/cli uses `unlockProject` only) | — | — |
| An idle or sleep lock | none exists in the service or the shell (searched) | — | — |

The owner's decision covers the lock route's answer only, so none of these is a fault; each says "locked" before the
work has stopped, as before this stage.

## 5. Timing of the stage's tests

| Test | Bound(s) in ms | Safe on a slow, loaded runner? | Still bites? | Proposal |
|---|---|---|---|---|
| the constant's test | none | yes | yes (fails if either constant moves) | — |
| K21 | took >= 290; < 2000; answeredAt >= exitedAt | yes (exit is a 300 ms timer; 1.7 s margin) | yes (B1, R4, R12 by `exitedAt`) | — |
| K21b | race 4000; took >= 1990; < 2500 | lower yes; upper 2500 is a 500 ms margin over the bound for an inject round trip, a risk under load | yes (B3 gives 3008) | `beforeEnd` 2000 ms, upper 3000, race 6000: B3 then gives about 4000 and still fails |
| K21c | < 1500 | yes (A's settle at about 10 ms) | yes (B5 gives 2003) | — |
| K21d | settle at 300; took < 2000 | yes | yes (B2) | — |
| K21e | < 200 twice | at risk (a GC pause or a slow fsync on a runner) | nothing it guards needs 200: a wrong wait would take 2000 | < 1000 |
| K21f | < 200, plus the spy | at risk, as K21e | the spy is the guard (R6) | < 1000 |
| second lock | each < 2000, each >= exit | yes | yes (B1) | — |
| unlock | answeredAt >= exitedAt | yes | yes (B1) | — |
| close | race 4000; >= 1990; < 2500 | upper at risk: the close runs heavy work on the same event loop during the wait | yes | upper 3000 (R14 and B4 still fail: 1608 and "late") |
| shutdown | race 4000; >= 1990; < 2500; close < 20000 | upper at risk, as close | yes | upper 3000 |

## 6. The other test files (point 6)

Of the 34 service test files that call the lock route, the lock waits only where the session's worker client is a real
`WorkerClient` with a job of that project in hand: fr825-service-lock, transcription-jobs, transcription-list-routes,
downloads-routes and library-gone (its `WorkerClient` describe). capture-queues, server and library-gone's other
describe use a stand-in object without the new methods: the `catch` makes the wait a no-op there. source-stops and most
others start with `worker: null`: no wait. In the real-client files the held jobs are on the HTTP stand-in, which answers
a cancel at once, so each lock waits only for that settle (tens of ms).

Runs at c8a23b4 (single files, foreground, nice 10):

| File | Result | Time | Earlier log |
|---|---|---|---|
| transcription-jobs.test.ts | 45 passed | 50.3 s | 101.6 s at stage 2 (`S2-32-svc-transcription-jobs.log`, a loaded machine): no growth |
| transcription-list-routes.test.ts | 24 passed | 12.8 s | none |
| downloads-routes.test.ts | 47 passed | 60.5 s | none |
| library-gone.test.ts | 35 passed | 31.8 s | none |
| lock-during-change.test.ts | 3 passed | 9.8 s | none |

None failed; none needs a run at 696de67.

## 7. What I could not check

- The real helper on macOS (a process slow to exit after SIGKILL); everything here uses the fake launcher or the fake
  speech helper.
- A real clock change: P1e and P1f mock `Date.now`, which is what both the route and the engine read.
- The UI race of S3-F1 in the real app: shown in the UI's own tests with the stand-in API; in the app it needs a refused
  read during the wait and an unlock typed (or pasted) within 2 s.
- The 40-odd lock-route files other than the five above were not run.

## 8. Questions for the coordinator

**E. The wait only for an encrypted project.**
(a) The guard in `lockSettled`: after `if (!c) return;`, `if (!s.repo.getProject(id).encryption.enabled) return;`
(inside the `try` or before it; the route has already passed `lockEncryptedNow`, which throws synchronously for an
unknown project, so `getProject` cannot throw here today). (b) The guard in the route, around the `await`.
(c) Leave it (a plain lock waits up to 2 s for jobs it does not cut).
Evidence: probe P3, 2012 ms with nothing cut; 3 ms with the guard; no test pins it either way (R15 passes 21/21).
Recommendation: (a), so every caller of `lockSettled` gets it, with a test "a plain project's lock answers at once while
its transcription runs; its process is not killed" (probe P3 with `took < 500` and `kills === 0`; it fails by assertion
without the guard: 2012).

**C. The constant.**
(a) Keep the service's own `LOCK_SETTLE_BOUND_MS`, pinned equal to the engine's by the existing test (it bites: any
change on either side fails it). (b) Export `LOCK_CANCEL_BOUND_MS` from packages/library/src/index.ts and use it (one
source; a one-line change in packages/library).
Recommendation: (a) for this stage (nothing in packages/library changes, and the pin test is a real guard); (b) when
packages/library is next opened for another reason.

**U. The screen after a late answer.**
(a) In the "Lock project" handler, call `markLocked(project.id)` and `lockEpoch.current += 1` BEFORE awaiting
`api.projects.lock` (the service counts the project locked at once, R386 b), then await the answer, then
`readTranscriptions()`; a failure goes through `fail` as now. This also fixes U1 (the decrypted list goes at the press,
as before this stage). Risk: a lock that fails (only an unknown project or no open library) would leave the screen
showing locked; both cases already change the screen through other paths. (b) Keep the order, but skip the late
`markLocked` when the project was unlocked here meanwhile (an unlock counter in a ref, bumped in `onUnlocked`, read
before and after the await). Fixes U2 only.
Recommendation: (a), with a UI test whose stand-in holds the lock's answer: the unlock form is shown before the answer;
an unlock made then is not undone when the answer arrives. No new sentence is needed for either option.

**Other questions.**
- F2: accept the service-only fix (one timer from one clock reading in `lockSettled`), or record it as a known limit?
  Recommendation: fix it; it is small and the bound is the owner's promise.
- F10: add the comment to the end-to-end scenario naming K21 as the guard? Recommendation: yes.
