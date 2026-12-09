# R29 stage S2: the fixer's report (the engine runs each transcription in a helper process of its own)

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/rehearsal`, branch `r29-s2-own-process`.
At the start: HEAD 0fe7e9c, `status --short` empty. At the end: HEAD b7c9d7b, `status --short` empty. Not pushed.
Logs, the mutation runner and its table are in the scratch folder
`/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29/` (all `S2-fix-*`):
`S2-fix-mutate.py` (the reviewer's runner, copied and changed to read `S2-fix-mutations.py`), `S2-fix-mut-<id>.log`,
`S2-fix-mut-batch<n>.txt`, `S2-fix-<n>-*.log`. Every command that could start the media worker's Python carried
`ORT_DISABLE_TELEMETRY=1`.

## 1. Each ruled point

| Point | State | Commit |
|---|---|---|
| P (F4) the `accepted` pid | done | 4d4a2ec |
| T `ORT_DISABLE_TELEMETRY=1` for the helper | done | 0866258 |
| A (F1) slot back at the exit | done | 694eb92 |
| B (F6) kill after the last frame | done | 7a9a500 |
| R `done` + exit 70, `done` + signal | done: confirmed by tests, no product change needed | 7a9a500 |
| F7 bounded lines | done | 35c739a |
| F12 dead tail | done (with F7) | 35c739a |
| D (F2, F3) tests for the guards | done; R5 and R15: no test (see 3) | b7c9d7b |
| F5 | done, with one product-file seam (see "done differently") | b7c9d7b |
| F11 the stand-in | done | b7c9d7b (pid in every mode: 4d4a2ec, as P asks) |
| F8, F9, F10 | nothing changed, as ruled | — |
| `PR_SET_DUMPABLE` limit | kept: the new tests look at helpers only through `kill 0` and `/proc/<pid>/stat` (the existing `alive`), the stand-in's own report, and exit codes | — |

**Done differently (said plainly):**
- F5 asked for a test-only reset "in the file". The slot counter is private to `job-process.ts`, so the reset is a
  test seam there: `resetSlotsForTest()` (throws unless NODE_ENV is "test"); it raises a generation number so that a
  release handed out before it gives nothing back (no negative count, no second slot). It is in the tests-only commit.
- B's short bound in tests: a new field `jobProcessSeams.exitAfterLastFrameMs` on the existing seam object (read only
  under NODE_ENV "test").
- F7: the launcher takes the frame bound as an option (`frameMaxBytes`, for tests). The kill at an overlong frame is
  done by the launcher (which pushes `malformed` and kills at once), not by the engine's loop.
- F5: beyond the ruling, two more waits that bit only by a time-out now end in an assertion: K7b bounds each of its runs
  (5 s; needed because, with A, a helper started on a locked project and never killed holds the slot, so M7 turned into
  a 30 s time-out), and K4's waits for the late exit's release of the name and for the offer are bounded and followed by
  an assertion (R25 and M6a now fail by assertion). Both are in the tests-only commit (amended into it before any push).

## 2. The product mends

### P (4d4a2ec)
- `job-process.ts`: `OneJobEvent` `accepted` gets `pid: unknown`; `parseFrame` keeps `o.pid` (line 193).
- `worker-client.ts` `runOwnProcess`, the `accepted` branch (line 1158), before the `running` line: when `e.pid` is not a
  number or not `proc.pid`: `malformed = true`, `decided = true` (nothing more it sends is taken), `proc.kill()`, no
  `running` line; it ends FAILED through the existing last line. Docstring updated. No sentence added.
- Stand-in: every mode sends its own pid; new modes `wrong-pid` (pid 1) and `no-pid`, both holding after `accepted`.
  The command line's stub already sent its own pid (and is run by its shebang, same pid): not touched.
- Tests: `P: ... (wrong-pid)` and `(no-pid)`: FAILED; journal exactly `queued`, `failed FAILED` (never `running`); the
  helper dead when `submit` rejects; `job.finished` empty, nothing at the output; nothing plain; slot free (`slotFree`,
  a helper that takes and gives back the slot, never leaving it taken). The launcher tests now expect `pid` in the
  `accepted` frame; the fake launcher's `accepted` frames name the fake pid.
- First failure (`S2-fix-1-P-red.log`): P tests `expected true to be false` (the helper alive after 5 s); launcher test
  `expected { event: 'accepted' } to deeply equal { event: 'accepted', pid: 2599 }`.
- Guard taken out (`if (false)`), `S2-fix-mut-P-guard.log`: both P tests fail by assertion (`expected true to be false`).

### T (0866258)
- `withTelemetryOff` (and `TELEMETRY_OFF`) moved from `worker-client.ts` to `job-process.ts` (lines 52-62) and exported;
  `worker-client.ts` imports it (no cycle: `worker-client.ts` already imported `job-process.ts`, not the other way).
  `jobProcessEnv` returns `withTelemetryOff({ ...out, TMPDIR, TEMP, TMP, PYTHONUNBUFFERED })` (line 74); the name is not
  on `JOB_ENV_NAMES`. `workerEnv` and `startWorker` use the same function as before.
- Tests: `jobProcessEnv` unit test expects `ORT_DISABLE_TELEMETRY: "1"`; new `T:` unit test with
  `{ ORT_DISABLE_TELEMETRY: "0", ort_disable_telemetry: "0" }` expects exactly `[["ORT_DISABLE_TELEMETRY", "1"]]`; K12
  sets the parent's value to "0" and reads exactly one key, "1", in the stand-in's report.
- First failure (`S2-fix-4-T-red.log`): `expected [] to deeply equal [ [ 'ORT_DISABLE_TELEMETRY', '1' ] ]` (K12 and T),
  and the unit test's object without the key.
- Mend out (`S2-fix-mut-T-off.log`): the same three tests fail by assertion.

### A (694eb92)
- `worker-client.ts`: `ownRef` gets `release?`; `runOwnProcess` records `boundWon` (line 1198) and in its `finally`
  (line 1221) hands the slot's `release` to `ownRef.release` when the bound won, else releases as before; the exit tail
  (`exitTail(tmp, proc, projectId, release)`, lines 1000 and 1330-1336) calls `release?.()` at the exit, before
  `releasePlace` and the re-offer. The exit-tail branch is taken exactly when the bound won (`cut.at && cut.posted &&
  !cut.ended && ownRef.proc`; a destruction after a lock returns early, so `leftInPlace` stays false).
- A close's bound: nothing to change. `runOwnProcess` arms its bound only at a lock; at a close it awaits the exit
  without bound and releases after it, so the slot already stayed taken until the exit (only `close()` itself returns
  at its bound).
- K4 extended: after the bound, another project's transcription is submitted; 300 ms later no second helper exists and
  it has not settled; after the late exit the name is freed, the offer comes once, the second helper starts, is driven to
  `done` and the run resolves with a result. K4 awaits its run with `within(…, 3 s)`; its fake helpers are ended by its
  own clean-up.
- First failure (`S2-fix-8-A-red.log`): `expected [ …(2) ] to have a length of 1 but got 2`. (My first red run,
  before the clean-up was added, hung: the second fake helper held the slot, every later test waited; I killed that run's
  process group after 600 s; its log `S2-fix-7-A-red.log` is empty.)
- The review's probe "a lock's bound passes with the process alive" (`S2-fix-zz-probe-own-process.test.ts`: the
  reviewer's file with `accepted` naming the pid and its expectation turned to 1; copied in as
  `packages/library/src/zz-fixprobe-own-process.test.ts`, run with `-t`, removed by name; `S2-fix-10-probe-slot.log`):
  "second helper started while the first has not exited: false; live at once: 1"; after the exit "second helper
  started: true; live at once (most): 1".
- Mend out (`release()` always, `S2-fix-mut-A-slot.log`): K4 fails by assertion (`... length of 1 but got 2`).

### B (7a9a500), with R
- `worker-client.ts`: `export const EXIT_AFTER_LAST_FRAME_MS = 10_000` (line 274). In `runOwnProcess`, `lastFrame()`
  (lines 1141-1147) arms one timer when a `done` (after `accepted`) or a `failed`/`refused` frame is taken; at its end it
  kills the helper. Cleared in the `finally` (line 1217). The outcome then follows the existing rules.
- `job-process.ts`: seam field `exitAfterLastFrameMs`.
- Stand-in modes `done-hang`, `done-exit-70`, `done-signal`.
- Tests: `B:` asserts the constant is 10 000, sets the seam to 300 ms, runs `done-hang` then `ok` (a launcher that takes
  its modes in turn): FAILED, helper dead, nothing stored, journal `failed FAILED`, nothing plain, slot free, the second
  transcription stored (two files). R: K14 gains `done-exit-70` and `done-signal`; both passed at once (FAILED, nothing
  stored): no product change.
- First failure: with the test alone, `expected undefined to be 10000` (`S2-fix-12-B-red.log`); with the constant and
  seam but no kill, `expected 'late' to be an instance of WorkerJobError` (`S2-fix-13-B-red2.log`).
- Mend out (the timer kills nothing, `S2-fix-mut-B-kill.log`): `B:` fails by assertion (`'late'`).

### F7 with F12 (35c739a)
- `job-process.ts`: `readLines(input, maxBytes, { line, overflow?, end })` (lines 126-178) replaces `readline` for both
  pipes: it splits on "\n" (drops a "\r" before it), keeps at most `maxBytes` of a line (copies, never the whole chunk),
  calls `overflow` once at the moment the line passes the bound, drops the rest while reading, and gives the line with
  `cut` true at its end. Standard output: bound `opts.frameMaxBytes ?? FRAME_MAX_BYTES` (128 MiB); on overflow the
  launcher pushes `malformed` and kills; a cut line is not parsed. Standard error: bound `LOG_LINE_BYTES` = 4 ×
  `LOG_LINE_MAX` bytes (enough for `LOG_LINE_MAX` characters of any kind), then sliced to `LOG_LINE_MAX` as before.
  `kill` is now one function shared by the overflow and the returned object. F12: `LOG_TAIL` and the 20-line `tail`
  removed; `node:readline` no longer imported here.
- Stand-in mode `long-frame` (a 64 KiB frame without its end, then hold).
- Tests: unit test of the reader with a bound of 10 (overflow reported before the line's end is written; the line
  given cut; a 10-byte line whole; the last line without "\n" given at the end); engine test with `frameMaxBytes`
  1 KiB: FAILED, helper dead, nothing stored, slot free. No test writes more than 100 KB.
- First failure (`S2-fix-16-F7-red.log`): `(0 , readLines) is not a function`; engine test `expected 'late' to be an
  instance of WorkerJobError`.
- Mends out: stdout bound `Infinity` (`S2-fix-mut-F7-frame.log`): engine test fails by assertion (`'late'`); the reader
  without its bound (`S2-fix-mut-F7-reader.log`): unit test `expected +0 to be 1` and engine test `'late'`.

## 3. The tests of D, F5 and F11 (b7c9d7b)

- R26 (ruling b): an `image.proxy` job of an encrypted project held by an HTTP stand-in (stateful: running until its
  cancel); `settledFor(p, now+400)` waits at least 390 ms, the run not settled, no helper started; after the caller's
  cancel, CANCELLED, and `settledFor` resolves at once.
- R23: after the spawn (seam) the journal file is put aside and a folder takes its name; the `running` write fails;
  the helper (holding) is dead when `submit` rejects with that error; nothing stored. Clean-up restores the journal.
- R8: stand-in `refused`: WorkerJobError INVALID_REQUEST; journal `queued`, `failed INVALID_REQUEST`.
- R21: fake helper sends `done` (its output folder holding a file) with no `accepted`, exit 0: FAILED, nothing published,
  journal `queued`, `failed`.
- R22: `progress` 0.3 before `accepted`, then `accepted`, `done`, exit 0: `onProgress` never called; FAILED.
- R3: the test holds the slot (another client); the client's job waits for it; `c.close()` is called and, in the same
  turn, the slot is given back: the job is granted it after `closed` and before the client's stop: WorkerUnavailableError,
  no helper started, journal `queued`.
- R6: lock and unlock while the helper holds; the run's last steps wait (seam) until the unlock and its own offer (passed
  over: still claimed) are done; then the job is offered again by the run's end, runs once: journal `queued, running,
  cancelled, queued, running, done`.
- R16: `jobProcessEnv` with `LD_PRELOAD`, `ld_preload`, `LD_LIBRARY_PATH`, `DYLD_INSERT_LIBRARIES` gives none; and the
  launcher with those set in the parent's environment: the stand-in's report holds no `LD_*`/`DYLD_*` name.
- R5, R15 (removal from `own` and `runs`): no existing thing shows them: `processesEnded`/`settledFor` over a leaked
  entry wait on an already resolved promise and resolve at once; no test added (confirmed: both mutations pass, 60/60).
- R1, R11: equivalent, nothing done.
- F5: the top-level `afterEach` polls the slot for up to 3 s; if it is not free it calls `resetSlotsForTest()` and throws
  "the transcription slot was not free after the test (freed now for the tests after it)". K4 bounded (above). K3:
  `within(p.exited, 1_000)` and less than 1 050 ms. M3 (SIGTERM) is still caught: the `trapterm` stand-in ignores
  SIGTERM, so no exit comes, `within` gives "late" after 1 s and `expect(exit).toEqual({ … SIGKILL … })` fails
  (`S2-fix-mut-M3.log`: `expected 'late' to deeply equal { code: null, signal: 'SIGKILL', …(1) }`).
  Proof that one fault no longer hangs the file: M17b finished in 17 s (the review: past 7 min), R7 (the slot never
  given back) in 221 s with every affected test failing loudly instead of hanging.
- F11: the stand-in answers an unreadable request line with ONE `refused` (INVALID_REQUEST) and exit 2; mode `refused`
  (no `accepted`, exit 2); after its last frame an end of input exits with that frame's code (0, or 2 after `refused`),
  before it with 70. Two tests spawn the stand-in directly and pin this.

## 4. The repeated mutations (one at a time, the whole file, restored by `git checkout -- <file>`)

| # | Mutation | Caught? | By |
|---|---|---|---|
| M1 | `onLock` without the kill | yes, assertion | K1, K1b, K2, K6, K7b, K25 |
| M3 | SIGTERM | yes, assertion | K3 |
| M6a | no re-offer at the late exit | yes, assertion (was: time-out) | K4 `expected [] to deeply equal [ Array(1) ]` |
| M7 | an `await` between the check and the spawn | yes, assertion (was a 30 s time-out after A, before K7b's bound) | K7b `lock after 2 microtasks: expected 'late' …` |
| M17 | two slots | yes, assertion | K18 ×2, K4, R3 (K8 by `until` time-out) |
| M17b | release not idempotent | yes, assertion; file finished in 17 s | K18 (slots) and the afterEach slot check |
| R3 | no `closed` check before the spawn | yes, assertion | R3 |
| R5 | never removed from `own` | no (nothing shows it) | — |
| R6 | `cut.ended` not set at the exit | yes, assertion | R6 |
| R7 | the slot never given back | yes, assertion; file finished (221 s) | K18 and the afterEach check in every later test |
| R8 | `refused` not a last frame | yes, assertion | R8 |
| R15 | never removed from `runs` | no (nothing shows it) | — |
| R16 | `LC_` prefix widened to `L` | yes, assertion | R16 |
| R19 | no bound at a lock | yes, assertion (was: whole file past 7 min) | K4 `expected 'late' …` |
| R21 | `done` taken before `accepted` | yes, assertion | R21 |
| R22 | `progress` taken before `accepted` | yes, assertion | R22 |
| R23 | a failed `running` write does not kill | yes, assertion | R23 |
| R25 | no exit tail at the bound | yes, assertion (was: time-out) | K4 `expected true to be false` and the afterEach check |
| R26 | `runs` only for transcriptions | yes, assertion | ruling b `expected 0 to be greater than or equal to 390` |
| P-guard, T-off, A-slot, B-kill, F7-frame, F7-reader | each mend taken out | yes, assertion | see section 2 |

Logs: `S2-fix-mut-<id>.log`; summaries `S2-fix-mut-batch1.txt` to `-batch6.txt` (M1 and M7 were run twice: the first
runs, before K7b's bound, are overwritten by the second ones; their first results are in `-batch3.txt`).

## 5. Runs (all foreground, under ten minutes each)

| Log | What | Result |
|---|---|---|
| S2-fix-0-baseline | fr828 at 0fe7e9c | 42 passed, 51.1 s (machine loaded) |
| S2-fix-1-P-red / 2-P-green | fr828 | 4 failed 40 passed, 27.4 s / 44 passed, 15.9 s |
| S2-fix-3 typecheck | package | exit 0 |
| S2-fix-4-T-red / 5-T-green | fr828 (+ worker-env) | 3 failed 42 passed, 10.9 s / 50 passed, 10.5 s |
| S2-fix-6 typecheck | package | exit 0 |
| S2-fix-7-A-red | fr828 | hung (see A), killed after 600 s, empty log |
| S2-fix-8-A-red / 9-A-green | fr828 | 1 failed 44 passed, 11.3 s / 45 passed, 12.4 s |
| S2-fix-10-probe-slot | the review's probe, one test | 1 passed, 39 skipped |
| S2-fix-11 typecheck | package | exit 0 |
| S2-fix-12/13-B-red / 14-B-green | fr828 | 1 failed 47 passed, 12.8 s and 16.6 s / 48 passed, 11.4 s |
| S2-fix-15 typecheck | package | exit 0 |
| S2-fix-16-F7-red / 17-F7-green | fr828 | 2 failed 48 passed, 16.2 s / 50 passed, 11.2 s |
| S2-fix-18 typecheck | package | exit 0 |
| S2-fix-19-D-run1 | fr828 | 60 passed, 12.4 s |
| S2-fix-20 typecheck | package | exit 0 |
| S2-fix-21-K7b, 22-K4 | fr828 | 60 passed, 13.5 s; 60 passed, 12.4 s |
| **S2-fix-30-final-lib** | fr828 + worker-env | **65 passed (2 files), 13.0 s** |
| **S2-fix-31-final-typecheck** | `pnpm run typecheck`, packages/library | **exit 0** |
| **S2-fix-32-final-svc-lock** | apps/library-service `fr825-service-lock.test.ts` | **10 passed, 21.6 s** |

No test failed by a time-out that I then called a failure. The command line's K22 was not run: its stub was not touched.
K20 (the real helper with fake speech) ran in each whole-file run, under a second each.

## 6. Where the order at a lock, a cancel, a destruction or a close changed

- Lock, bound passed before the exit (A): the slot is no longer given back in `runOwnProcess`'s `finally`; the exit
  tail, at the exit, gives back the slot, then frees the name, then re-offers. Lock with an exit before the bound:
  unchanged.
- After a last frame (B): a timer of 10 s from the first taken last frame kills a helper that has not exited; cleared
  when the run ends. This adds a kill on every path where the helper hangs after its last frame; nothing else moves.
- P: a kill at a wrong `accepted`, before any `running` line (a new end, not a change of an existing order).
- F7: a kill at an overlong frame (a new end).
- Cancel, destruction, close: unchanged (the lock's steps in `onLock`/`onDestroy`, the HTTP path and other job kinds
  untouched).

## 7. Outside the bounds / unsure

- Files changed: `job-process.ts`, `worker-client.ts`, `fr828-own-process.test.ts`, `job-process-standin.mjs` only.
  `worker-env.test.ts` and the command line's stub were not changed (worker-env passed unchanged after the move).
- `readLines` splits only on "\n"; `readline` also split standard error on a lone "\r" (progress bars). Such output is
  now one line, cut at the bound. It affects only what `onLog` receives (logs), never frames (JSON escapes "\r").
- `readLines` has no `error` listener, as `readline` had none.
- B's timer is armed only by a TAKEN last frame; a `done` before `accepted` (malformed) arms nothing; such a helper that
  then hangs is not killed by B (it was not before either).
- P sets `decided = true` to ignore every later frame of a helper with a wrong pid (so a second, correct `accepted`
  cannot write `running`).
- The test seams `resetSlotsForTest` and `exitAfterLastFrameMs` live in the product file `job-process.ts` (guarded by
  NODE_ENV "test").
- M17's K8 still waits through an `until` time-out (other tests catch M17 by assertion).
- `S2-fix-*` scratch files are mine and kept as evidence; nothing of `S2-` or `S2-rev-` was changed. The probe copy in
  the worktree was removed by name before any commit.
- Processes: `ps` at the end showed no vitest, stand-in, one-job or fake-speech process. The killed hung run left four
  vitest zombies for a moment; they were gone at the next check.

## 8. State

`git status --short`: empty.

`git log --oneline -10`:
```
b7c9d7b FR-828 point 4: tests for the guards the review found untested, a slot check after each test, a truer stand-in
35c739a FR-828 point 4: no line of a helper is held whole in the engine's memory
7a9a500 FR-828 point 4: a helper that does not exit after its last frame is killed
694eb92 FR-828 point 4: the transcription slot is given back at the helper's exit, never at a lock's bound
0866258 FR-828 point 4: the helper's environment always switches off the voice filter's usage reporting
4d4a2ec FR-828 point 4: the engine kills a helper whose accepted frame names another process
0fe7e9c Merge the telemetry mend with the one-job helper's finished branch (fr-872-telemetry-off 43a7b26) into stage 2
43a7b26 Merge the one-job helper's second fix round (r29-s1-one-job b6bbe88) into the telemetry mend
b6bbe88 media worker smoke test: one-job kills assert the recognition had begun; an accepted frame without pid fails
ff3cf31 media worker tests: the one-job helper's guards around its last frame, and the 70 side without chance
```
