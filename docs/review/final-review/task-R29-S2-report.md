# R29 stage S2: report (the engine's side of FR-828 point 4)

Done: yes. Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/rehearsal`, branch `r29-s2-own-process`, base b448e4e, head **28c4a5e**. Not pushed.

## 1. Commits, files and line counts

| Commit | What |
|---|---|
| 2fa465a | the launcher `packages/library/src/job-process.ts`, the engine's stand-in program and the launcher's tests |
| 14073cb | the client `packages/library/src/worker-client.ts` and its tests (K1 to K25) |
| 28c4a5e | the wiring: `apps/library-service/src/state.ts`, `packages/library/src/media-worker.ts`, the service and command-line K22 tests, the command line's stub worker taught `--one-job` |

`git diff --stat b448e4e HEAD`:

| File | Lines |
|---|---|
| packages/library/src/job-process.ts (new) | +245 |
| packages/library/src/worker-client.ts | +300 / −66 (part of it the HTTP branch re-indented) |
| packages/library/src/index.ts | +2 |
| packages/library/src/media-worker.ts | +3 / −1 |
| apps/library-service/src/state.ts | +7 / −4 |
| packages/library/src/fr828-own-process.test.ts (new) | +1,126 |
| packages/library/tests/fixtures/job-process-standin.mjs (new) | +118 |
| apps/library-service/src/fr825-service-lock.test.ts | +91 (two K22 tests) |
| apps/cli/tests/stub-transcribe-worker.mjs | 96 changed (a `--one-job` mode; the HTTP mode kept) |
| total | 1,948 insertions, 111 deletions |

Product lines: about 245 + 300 + 12 = 560 added. That is above the plan's ~450, partly because of the re-indented HTTP branch. I judged it not "much larger", so I did not stop. Test lines about 1,430 with the fixtures, a little above the ~1,250 planned.

## 2. The exact order

Line numbers are in `packages/library/src/worker-client.ts` at 28c4a5e unless noted.

**At a lock** (`lockProject` runs the onLock listeners synchronously):
1. onLock: `cut.at` set, `cut.by = "lock"` (783).
2. `ownRef.proc?.kill()` — SIGKILL, synchronous, inside `lockProject` (784).
3. `holdPlace(tmp)` (785): the folder's name is held.
4. `lockStop` aborts; `armBound` (1113–1116) starts a timer to `cut.at + LOCK_CANCEL_BOUND_MS` (2000 ms).
5. `runOwnProcess` races `proc.exited` against the bound (1170). On the exit: `cut.ended = true` (1172), at most 1 s for the frames (1174), `decided`, the pending `running` write awaited (1177), then `undefined` (1178).
6. Back in `runClaimed`: `undefined` leads to `cancelForLock` (the cancelled-locked line; the job is kept) (841–842).
7. finally: place released if the process exited (988–989); if the bound passed first (`cut.at && cut.posted && !cut.ended && ownRef.proc`), `exitTail` (993, 1300–1306) keeps the place held until the exit, then `releasePlace` and `reofferIfFree`.
8. `settled` of the run resolves last (after `runSeams.beforeEnd`, `claimed.delete`, `leave`, the re-offer) (665–677); `processesEnded` (393) and `settledFor` (401) wait for these by project.

A lock before the spawn: the one synchronous step at 1094–1107 checks `stop.aborted || endedBy()` and returns `undefined` before `start`; a lock while waiting for the slot rejects `acquireSlot` (1082–1084) and returns `undefined`.

**At a cancel** (the person's, `job.signal`):
1. `cancelKill` (1109–1111): SIGKILL.
2. the exit arrives (1170), `cut.ended`, frames drained, `decided`.
3. `callerStop()` (1179) throws CANCELLED (or the JobInterruptedError).
4. `runClaimed` records cancelled; the work folder is removed in finally; `release()` of the slot (1191).

**At a destruction** (onDestroy):
1. `cut.by = "destroy"` (794).
2. `ownRef.proc?.kill()` (795).
3. `setAsideAndHold(tmp)` (796); the overwrite runs only after the exit (the destruction's own path waits through `endDestruction`).
4. `runOwnProcess` returns `undefined` at the exit; `runClaimed` throws `JobEndedByDestructionError` (841).

**At the library's close** (`close`, 433–442):
1. `closed = true` (434).
2. Every own process is killed (436–437).
3. Their exits are awaited up to `LOCK_CANCEL_BOUND_MS` (438).
4. `ending.abort()` (439): the tails end; slot waits reject; a waiting job never starts (and the `closed` check at 1096 covers a job between the slot and the spawn).
5. The writes and tails in progress are awaited (440–441). The jobs stay pending.

## 3. Tests: what each asserts, and its first failure

The first red runs:
- `S2-1-launcher-red.log`: "Cannot find module './job-process.js'". The launcher's code had been drafted before this run (the file was not yet in place at the time), so this red proves only that the module was absent, not each assertion. Said plainly.
- `S2-11-client-red.log`: 29 failed, 11 passed (the launcher's tests).
- `S2-24-K22-red.log`: command-line K22 red with "no".
- `S2-26-svc-K22-red.log`: service K22 red with "no" and "expected undefined to be {start}".
- `S2-36-cli-transcribe.log`: the command line's transcribe test red once the wiring was in, before the stub learnt `--one-job`.

`packages/library/src/fr828-own-process.test.ts` (42 tests):

| Test | Asserts | First failure |
|---|---|---|
| launcher: line protocol | accepted, progress, one done, exit 0; the request line carries `parent: process.pid` | module missing (S2-1) |
| launcher: malformed | not JSON, not an object, an unknown event are all `malformed` | module missing |
| K3 | a SIGTERM-trapping process is dead within 200 ms | module missing |
| K23 (launcher) | a missing program: `exited` resolves with startFailed at once; frames end; kill() does not throw | module missing |
| K24 (launcher) | 1 MB of stderr does not block; done comes; exit 0; lines go to onLog | module missing |
| K12 env/argv/TMPDIR | no secret, proxy or tools folder; its own TMPDIR; no path added to argv | module missing |
| K12 descriptors (Linux) | descriptors 0, 1, 2 only while the parent holds a database and a file open | module missing |
| workerArgv | `AO_WORKER_BIN --one-job`, else `python -m ao_worker.one_job` in the worker's folder | module missing |
| jobProcessEnv | the allow-list, its own temp folder, PYTHONUNBUFFERED | module missing |
| K18 (slots) | one at a time; FIFO; an aborted wait holds nothing | module missing |
| K20 (needs the venv) | a parent killed with SIGKILL: its `--one-job` child is gone within 2 s | module missing |
| K1 | lock: process gone, nothing plain, cancelled-locked, job kept, name free | "timed out waiting" (S2-11) |
| K1b | the kill is sent before `lockProject` returns | TypeError: Cannot set properties of undefined (setting 'beforeEnd') |
| K2 | processesEnded waits for the exit, not the kill | timed out waiting |
| K4 | past the bound: processesEnded and the job end; name held; at the late exit freed and re-offered once | timed out waiting |
| K5 | lock and unlock at once: one re-run, one stored transcript | timed out waiting |
| K6 | lock right after the spawn: killed, never running, cancelled-locked | expected WorkerJobError: no … to be an instance of ProjectLockedError |
| K7 | lock just before the spawn: nothing started | same |
| K7b | a lock after 0..11 microtasks: never a process on a locked project; every started one killed | "lock after 0 microtasks: expected WorkerJobError …" |
| K8 | lock during the slot wait: nothing started; cancelled-locked; `settled` | timed out waiting |
| K9 | cancel: killed, cancelled, folder gone, process dead when submit rejects | timed out waiting |
| K10 | destruction overwrites only after the exit; certificate; job ended for good | timed out waiting |
| K11 | close ends every process first; jobs pending; a slot-waiting job never starts | timed out waiting |
| K13 | encrypted: texts on the pipe, nothing plain under the library, stored sealed, returnText never recorded | WorkerJobError: no |
| K14 ×5 (done-exit-1, done-twice, not-json, no-result, bad-texts) | FAILED, nothing stored | expected 'INTERNAL' to be 'FAILED' |
| K14c | an exit with stdout still open: FAILED | (added later for mutation M14b; red under M14b) |
| K14b | a failed frame's code is recorded | expected 'INTERNAL' to be 'TOOL_NOT_INSTALLED' |
| K15 | a process killed by someone else: FAILED, not pending | expected 'INTERNAL' to be 'FAILED' |
| K16 | onProgress once per change | WorkerJobError: no |
| K17 | a lock kills only its own project's processes; processesEnded/settledFor by project | timed out waiting |
| K18 (engine) | at most one process; the second after the first ended | timed out waiting |
| K19 | a plain project also uses the process; publishes from out/ | WorkerJobError: no |
| K23 | start failure: WorkerUnavailableError within 1 s; pending; name free | expected WorkerJobError: no … to be an instance of WorkerUnavailableError |
| K24 | chatty stderr: transcript stored | Target cannot be null or undefined |
| K25 | settledFor: last journal line written, no key copy held | timed out waiting |
| interrupt | close kills and leaves pending | timed out waiting |
| client without a launcher | the HTTP path stays | TypeError (runSeams missing) |
| K22 (command line) | startMediaWorker's client runs a transcription in its own process; the worker's HTTP gets none | "no" (S2-24) |

`apps/library-service/src/fr825-service-lock.test.ts`:

| Test | Asserts | First failure |
|---|---|---|
| K22 (service), default provider | the transcription reaches `--one-job`; HTTP gets no audio.transcribe | "no" |
| K22 (service), workerClientFor | the launcher handed in is passed through | expected undefined to be {start} |

`apps/cli/src/cli.test.ts` "transcribe adds a transcript": unchanged test. It was red after the wiring (S2-36, the stub answered `--one-job` as an HTTP worker) and green once the stub had a `--one-job` mode.

## 4. Mutations of design H and their guards

All were caught by an assertion, not by a time-out (logs S2-7, S2-8, S2-15, S2-17, S2-18, S2-29; runner `s2_mutate.py`).

| Mutation | Caught by |
|---|---|
| M1: kill moved after `holdPlace`; M1b: kill moved into a microtask | K1b |
| M2: processesEnded resolves at the kill | K2 |
| M3: SIGTERM instead of SIGKILL | K3 (200 ms `within`) |
| M5: no bound / `cut.ended` set at the bound | K4 |
| M6a/M6b: no re-offer at the late exit / twice | K4 (M6a through "timed out waiting" in its `until`), K5 |
| M7: check before an await, not in the spawn's synchronous step | K7b; M7b K7 |
| M8: slot wait not aborted by the lock | K8 (after the fix described below) |
| M9: cancel does not kill | K9 ('late' assertion) |
| M10: destruction does not wait for the exit | K10 (after the fix) |
| M11: close does not kill | K11 |
| M12a/b/c: env leaks a secret / proxy / no own TMPDIR | K12 |
| M13: request sent with the plain texts recorded | K13 |
| M14a: exit code ignored; M14b: end of output ignored; M14c: two done frames taken; M14d: malformed ignored | K14 ×5, K14c |
| M15: a foreign kill left pending | K15 |
| M16a/b: progress on every frame / before accepted | K16 |
| M17: slots >1 / release not idempotent | K18 (launcher and engine) |
| M18a/b/c: service, cli, workerClientFor without the launcher | the three K22 tests |
| M24: start failure as FAILED | K23 (1 s `within`) |
| M25: stderr not drained | K24 (bounded wait) |
| M26: settledFor resolves before the finally | K25 |
| no `parent` in the request; a path in argv | launcher protocol test; K12 |
| failed frame ignored; closed recorded as FAILED; running recorded after a lock | K14b; K11; K6 |

## 5. Runs (all passed in their last run)

| Run | Result |
|---|---|
| fr828-own-process (final, S2-34) | 42 passed, 11.5 s; slowest K14c 1,047 ms |
| fr825-worker-lock | 56 passed, 78 s |
| worker-client | 32 passed, about 11 s |
| library transcription-jobs | 15 passed |
| fr834-destroy-ends-jobs | 39 passed, 66 s |
| fr834-review-fix | 26 passed, 68 s |
| fr837-working-copies 25; fr838 9; capture/fr837-capture-copies 4; transcript-store 6; worker-env 3; worker-tools 10 | all passed |
| service fr825-service-lock (S2-31) | 10 passed, 41 s |
| service transcription-jobs (S2-32) | 45 passed, 102 s |
| service transcription-list-routes (S2-33) | 24 passed, 16 s |
| cli.test.ts whole file (S2-35) | stopped by my own `timeout 580` with no output (vitest prints at the end); then run in two parts: library and capture groups (S2-38) 22 passed, 214 s; the other groups (S2-39) 23 passed, 289 s; together all 45 |
| tsc | library, service, cli: clean |

Not run: the e2e specs (none can be run under ten minutes with what is built, and stage 3's route is not built); `packages/library/src/repo/lock-mid-read.test.ts` (forbidden); no lint script exists.

**ORT_DISABLE_TELEMETRY:** every run listed above had started or finished before the coordinator's message arrived (the last, S2-39, was already running), so none ran with the variable; no command started the worker after that message. And note: setting it in a test command would not reach the worker's Python anyway: the helper's spawn environment is built by its own list, `jobProcessEnv` in `packages/library/src/job-process.ts` line 53 (names at 46–50), and the long-lived worker's by a separate one, `workerEnv` in `packages/library/src/worker-client.ts` line 1841 (names 1826–1834, prefixes `LC_`, `XDG_`, `AO_`). Neither lets `ORT_DISABLE_TELEMETRY` through. So the runs that started the real worker (cli capture and transcribe groups, K20 with the venv fake, K22) ran without it, whatever the shell had.

## 6. Where the code differs from the design

- `TRANSCRIPTION_SLOTS = 1` (ruling).
- `workerClientFor(Client, worker, repo, index?, jobProcess?)` takes the launcher as an extra argument; `defaultWorkerProvider` builds it.
- The stand-in takes its mode from argv (the job process's env allow-list does not pass a `STANDIN_MODE`).
- The launcher has a `command` option (for tests and K22).
- A `done` frame is taken only after `accepted`.
- After the exit, at most 1 s (`FRAMES_AFTER_EXIT_MS`) for the end of output; without it, FAILED (K14c).
- A `closed` check in the spawn's synchronous step.
- No `afterAccepted` seam.
- K12's descriptor check lists `/proc/$$/fd` in a `/bin/sh` subshell.
- The job's private temp folder is made before the slot wait.
- The command line's stub worker (`apps/cli/tests/stub-transcribe-worker.mjs`) needed a `--one-job` mode; its HTTP mode now also honours `returnText` (one shared function).

## 7. Uncertain

- A destruction under a process that never exits: after `endDestruction`'s bound the overwrite can go ahead while the process lives (SIGKILL makes this near impossible on Linux; not on a hung NFS or D-state).
- The cli whole-file run does not fit in ten minutes on this machine; it was run in two parts.
- The first launcher red proves only a missing module (code drafted before the run).
- K20 and the K12 descriptor test run on Linux only; Windows `kill()` is untested here.
- `ORT_DISABLE_TELEMETRY` cannot reach the worker through either allow-list (section 5); whether the fake-speech path imports onnxruntime was not checked.
- Processes seen during the runs, `S1-fix-worker-forking-mac --one-job` and its python child, belonged to the S1 fix agent (its scratch name), not to this work; none of mine remained (`pgrep -f one-job`, `job-process-standin`, `stub-transcribe`).

## 8. State

`git status --short`: empty.

```
28c4a5e FR-828 point 4: the service and the command line run each transcription in its own process
14073cb library: the worker client runs each transcription in its own process and kills it
2fa465a library: a launcher that runs one transcription in a process of its own (job-process.ts)
b448e4e media worker: `ao-worker --one-job`, its smoke checks and the fake-speech script
26d2d60 media worker: one transcription in a process of its own (ao_worker.one_job)
```
