# Round 29, stage 3 (FR-828 point 4): the lock route waits — builder's report

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/rehearsal`, branch `r29-s3-lock-waits`, from 696de67 (checked
first: branch right, head 696de67, status empty). Logs: `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29/S3-*.log`.

## What I built

- `apps/library-service/src/state.ts`
  - `export const LOCK_SETTLE_BOUND_MS = 2_000` (after `workerClientFor`). The engine's `LOCK_CANCEL_BOUND_MS` is not
    exported by `@ao/library` (its `index.ts` does not list it), and the brief forbids changes in `packages/library`
    beyond a test seam, so the service has its own constant; a test pins it equal to the engine's
    (`expect(LOCK_SETTLE_BOUND_MS).toBe(LOCK_CANCEL_BOUND_MS)`, the engine's imported by relative path in the test).
    The coordinator may prefer to export the engine's constant instead (one word in `packages/library/src/index.ts`).
  - `ServiceState.lockSettled(s, id, at)` (after `lockEncryptedNow`): no worker client → returns at once; else
    `const until = at + LOCK_SETTLE_BOUND_MS; await c.processesEnded(id, until); await c.settledFor(id, until);` inside a
    `try` whose `catch` swallows (both engine methods never reject; the `try` covers a stand-in client in other test
    files that lacks them). Never rejects; never past `until`.
- `apps/library-service/src/routes/projects.ts`, the lock route: `const at = Date.now();` after `projectParam` and
  BEFORE `lockEncryptedNow`; the order before the wait unchanged (`void lockEncryptedNow(s, id, "lock")`, then
  `publishState()`); then `await state.lockSettled(s, id, at);`, then the same answer `{ unlocked: false }`.
  The folder-gone branch (`lockWhileGone`, first line of the route) returns before any of this and does not wait;
  `lockEncryptedNow(…, "gone")` is not touched.
- Nothing in `packages/library` changed. No word a person can see was added or changed.

Commits: `a6da6cc` (service change and its tests), `c8a23b4` (the end-to-end scenario).

## Tests (apps/library-service/src/fr825-service-lock.test.ts, new describe at the end)

Test helpers added in that file: a fake job-process launcher (processes say `accepted` at once, write a plain mark
into their `out/` folder, exit `exitAfterKillMs` after a kill or never until the test ends them; `finish()` sends the
`done` frame with texts when `returnText` is asked, then exit 0); the provider takes an optional launcher;
`encryptedService` takes a launcher and extra start options; afterEach ends every fake process, clears
`runSeams.beforeEnd`, and (after the service closes) checks the one transcription slot is free (else frees it and
fails loudly, as the engine's file does).

Red run before the code: `S3-1-red.log` (10 failed, 11 passed). Each new test's first failure:

| Test | First failure (before the code) | Time with the code (`S3-14-final-service-lock.log`) |
|---|---|---|
| the service's bound is the engine's | `AssertionError: expected undefined to be 2000` | — |
| K21 (exit 300 ms after kill) | `AssertionError: the process had exited when the lock answered: expected 0 to be greater than 0` | 306 ms (exit 4 ms before the answer) |
| K21b (never exits) | `AssertionError: expected 4 to be greater than or equal to 1990` | 2005 ms; place held; slot taken until the test ends the process |
| K21c (B never exits; lock A) | `AssertionError: expected +0 to be 1` (A's OCR not yet asked to cancel when the answer came) | 10 ms |
| K21d (OCR settles 300 ms after lock) | `AssertionError: the OCR's run had settled when the lock answered: expected 0 to be greater than 0` | 301 ms (settle at 300 ms) |
| K21e (no client; no job) | passed before the code too (nothing to wait for; it guards against a wait added where none is due) | 2 ms and 2 ms |
| K21f (folder gone) | `Error: lockSettled does not exist` (the spy on the method; not an assertion — the method did not exist yet) | 5 ms; `lockSettled` never called |
| second lock during the wait | `AssertionError: expected 0 to be greater than 0` | 304 ms and 254 ms |
| unlock during the wait | `AssertionError: expected 1796792905513 to be greater than or equal to 1796792905812` | lock 306 ms |
| close of the library during the wait | `AssertionError: expected 4 to be greater than or equal to 1990` | lock 2003 ms |
| shutdown during the wait | `AssertionError: expected 3 to be greater than or equal to 1990` | lock 2002 ms; shutdown ended 3971 ms after it began |

Green after the code: `S3-2-green.log` (21 passed).

### Mutations (each alone, restored after; each run is the whole file)

| Mutation | Log | Fails, by assertion |
|---|---|---|
| M4: route `void state.lockSettled(...)` (not awaited) | `S3-3-mut-M4.log` | K21 (`the process had exited when the lock answered: expected 0 to be greater than 0`) and K21b, K21c, K21d, second lock, unlock, close, shutdown — 8 failed |
| `lockSettled` awaits only `processesEnded` | `S3-4-mut-only-processesEnded.log` | K21d (`the OCR's run had settled when the lock answered: expected 0 …`), K21c — 2 failed |
| the deadline counted again for the settle (`settledFor(id, Date.now() + bound)`, i.e. `at` taken after the wait began) | `S3-5-mut-deadline-again.log` | K21b (`expected 3008 to be less than 2500`) — 1 failed |
| the bound left out (`until = at + 60_000`) | `S3-6-mut-no-bound.log`, then `S3-8-mut-no-bound-again.log` | K21b (`the lock answered within 4 s: expected 'late' not to be 'late'`, its own 4 s race). In the first run the close and shutdown tests failed by TIME-OUT; I gave them their own 4 s race on the lock, and the second run shows all three failing by assertion |
| the wait asks every project (`processesEnded`/`settledFor` over every project of the library) | `S3-7-mut-every-project.log` | K21c (`expected 2003 to be less than 1500`) — 1 failed |

K21b relies on `runSeams.beforeEnd` (an existing test seam) delaying the run's end by 1 s, so that a deadline counted
again for the settle shows (without it the settle comes a few ms after the bound and the mutation would pass). K21d
uses the same seam to make the OCR's settle come 300 ms after the lock. No mutation was run for K21f (not asked).

## Second lock, unlock, close, shutdown during the wait

- **A second lock**: both answered 200, each after the process's exit and within the bound; one process, killed once;
  the project stays locked. The second request's `lockProject` on a locked project is harmless; its own `at` is later.
- **An unlock**: works (200); the lock also answers 200 after the exit; the project ends unlocked; the cut
  transcription is offered again exactly once (a second process, run to its end; one transcript version pair stored,
  no third process; no work folder and nothing plain left). This follows D.6 (whichever of the unlock's offer and the
  run's own re-offer comes second finds it claimed or done).
- **A close of the library** (`POST /libraries/close`): both answered 200; the lock at the bound (2003 ms) with a
  process that never exits (the close kills it and waits for it up to its own bound too). `lockSettled` keeps using
  the session's (now closed) client, whose sets still answer; nothing there throws.
- **The service's shutdown** (`svc.close()`): the lock answered 200 at the bound (2002 ms); the shutdown waits for
  requests in flight (R101 M7), so it waits for the lock's answer, then closes; it ended about 4 s after it began.
  The shell's 5 s grace for the service is not exceeded by the wait alone (2 s), but a quit right after a lock during
  a stuck process could now take up to 2 s longer before `state.shutdown()` begins.

## Who calls the route, and what depends on a quick answer

- `packages/ui/src/api/library.ts:421` (`projects.lock`), called only from `packages/ui/src/screens/Library.tsx`
  (the "Lock project" button, about line 940): `edit("Locking the project", …)` awaits the answer, THEN
  `markLocked(project.id)` and `readTranscriptions()`. The plain request has no time-out (`client.ts` times only the
  event stream). So: the published state (event stream) says locked at once, but this screen's own `markLocked` and the
  button's busy guard (`locking.current`) wait for the answer, up to 2 s. Until the answer the button stays (a second
  press is ignored by the guard). No screen changed.
- End-to-end specs that lock via the API: `e2e/find.spec.ts:502`, `e2e/reader.spec.ts:426` and `:992`, and the UI
  press in `e2e/library.spec.ts:223`; none has a transcription running then, and none times the answer.
- Service tests that call the lock route: about 40 files. None asserts a time near a lock call (grep). Those that lock
  while an HTTP worker stand-in holds a job of the project (e.g. `transcription-jobs.test.ts`, `source-stops.test.ts`,
  the FR-825 file) now wait for that job's settle, up to 2 s per lock; with a stand-in client that lacks the new
  methods the `try` makes the wait a no-op. I did not run those files (brief: no whole suites).

## End to end

`e2e/whole-channel.spec.ts` had NO scenario that locks during a held transcription (its projects are plain; nothing
there locks). I added one (design G.4), scenario 6: `setUp` takes an optional passphrase (an encrypted project),
the channel is captured with Transcribe, the speech is held, and once `heldSpeech()` is 1 the project is locked
through the API; when the answer has arrived `heldSpeech()` (the live-marker count) must be 0, read at once.

Run once, that one spec file in Chromium, limited with `-g` to the new scenario (the file's other five scenarios
would not fit in ten minutes): `pnpm e2e -- --app-only whole-channel.spec.ts --project chromium -g "a lock during a
held transcription"` with ORT_DISABLE_TELEMETRY=1 → 1 passed (9.9 s), `S3-12-e2e.log`. I removed the report file
the run wrote (`reports/playwright-app.json`, by name; the ignored folder `reports/` stays, I cannot tell whether it
existed before).

Honesty check: under M4 (route not awaiting) the same scenario ALSO passes (`S3-13-e2e-mut-M4.log`, 8.6 s): the
SIGKILLed helper is dead and reaped within the time the answer travels to the test. So the e2e assertion does not by
itself catch M4; K21 does.

## Final runs (each a single command)

- `src/fr825-service-lock.test.ts`: 21 passed, 50.4 s (`S3-14-final-service-lock.log`).
- `packages/library` `src/fr828-own-process.test.ts`: 70 passed, 13.9 s (`S3-15-final-engine-own-process.log`).
- Typecheck `apps/library-service`: exit 0 (`S3-16-final-typecheck-service.log`).
- Typecheck `packages/library`: exit 0 (`S3-17-final-typecheck-library.log`).
- Also: typecheck of `e2e` exit 0 (`S3-11-typecheck-e2e.log`).
- No test failed only by a time-out except the two noted under the no-bound mutation (then fixed by a race).
- Processes: after the last run `ps` showed no vitest, Playwright, Chromium, stand-in, worker or service process.

## What I am unsure of

- The service's own copy of the 2 s constant (see above) versus exporting the engine's.
- K21c's "A's own work" (an OCR on the HTTP stand-in) settles within ~10 ms of the lock, so the test proves "does not
  wait for B" more than "waits exactly for A"; K21 and K21d cover the latter.
- K21f checks the folder-gone lock with a spy on `lockSettled` plus timing; the going itself takes ~8 s in that test
  (the session's stop waits for a process that never exits; `closeGraceMs: 200` shortens one wait).
- The e2e scenario uses an encrypted project for a channel capture, which no other scenario did; it passed once.
- The 2 s wait now also holds up a shutdown that arrives during it (bounded; see above).

## Where a reviewer should attack first

1. The route's order: `at` before `lockEncryptedNow`; nothing awaited before `publishState()`.
2. `lockSettled`'s single deadline: any path that counts it again (K21b's 1 s settle delay is what makes that show).
3. Only this project: the engine's filters by `projectId` (K21c). Also a lock of a PLAIN project through the API (the
   screen shows the button only for encrypted ones): a lock cuts nothing there, so with a job of that project running
   the answer now waits the full 2 s. Not tested; I left it as the design reads ("every job of the project").
4. The `try/catch` in `lockSettled` hiding a real fault (it can only catch a missing method).
5. The e2e scenario's weakness under M4 (above).

## State

`git status --short`: empty. `git log --oneline -4`:

```
c8a23b4 FR-828 point 4: end to end, no transcription process alive when the lock answers
a6da6cc FR-828 point 4: the lock route answers once the project's work has stopped
696de67 FR-828 point 4: a test that the launcher itself kills a process whose frame passes the bound
fc9e4a0 Test the exit bound after failed and refused, the overlong frame mark and the log line bound
```
