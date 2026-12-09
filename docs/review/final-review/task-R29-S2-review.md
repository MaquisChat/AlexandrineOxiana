# R29 stage S2: adversarial review (the engine runs each transcription in a helper process of its own)

Reviewer: a fresh agent, read only. Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/rehearsal`, branch `r29-s2-own-process`.
At the start: HEAD 2062a30, `status --short` empty. At the end: HEAD 2062a30, `status --short` empty, `git diff --stat` empty.
Logs, probes and the mutation runner are in the scratch folder
`/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29/` (all files `S2-rev-*`).
The probe sources are kept there as `S2-rev-zz-probe-own-process.test.ts` and `S2-rev-zz-probe-standin.mjs` (in the
worktree they were `packages/library/src/zz-probe-own-process.test.ts` and `packages/library/tests/fixtures/zz-probe-standin.mjs`).

## Verdict

**NOT READY.** No Critical finding: in every probe the lock sent SIGKILL inside `lockProject`, no helper was ever started
for a locked project, and nothing plain was left. But product code still has to change: the `pid` guard of question P,
`ORT_DISABLE_TELEMETRY` of question T, and (by the coordinator's choice) when the slot is given back after a lock's
bound (F1). Several guards have no test (F2, F3). Everything else is Minor.

## 1. What was built, point by point

Line numbers are in `packages/library/src/worker-client.ts` at 2062a30 unless said otherwise.

### Design D.1 (the life of one process)

| Step | State | Where / how |
|---|---|---|
| 1 up to `outDir` unchanged | done | 701-827 unchanged |
| 2 slot, then the stops checked | done differently | 1082: the slot waits on `AbortSignal.any([stop, ending.signal, job.signal])`; the checks after it are the synchronous step 1094-1096 (no `await endIfCut()`), which comes to the same thing. `privateDir(tmp/tmp)` is made before the slot wait (1079), as D.5.2 allows |
| 3 one synchronous step | done | 1094-1106: check, `start`, `ownRef.proc`, `own`, `cut.posted`, with no `await` in between (the test seam at 1093 only runs under NODE_ENV test) |
| 4 the cancel kills | done | 1109-1111 |
| 5-7 the helper | stage S1 | — |
| 8 frames | done, stricter | 1131-1168: `accepted` writes `running`; progress once per change; `done` kept only after `accepted`; `failed`/`refused` kept; anything else, and a `progress` before `accepted` or with a value that is not a finite number, marks the run malformed |
| 9 exit, `cut.ended`, `release()` | done differently | 1170-1175; `release()` is in the `finally` (1191), so it also runs when the BOUND wins, while the helper is still alive (F1). Removed from `own` at the exit (1106) |
| 10 the outcome | done | 1176-1186 and 838-842: the caller's signal is checked before the destruction and the lock, as in the HTTP path (`:773-776` of the design, which D.5.2 says to keep) |

### Design D.2 (the lock)

| Step | State | Where |
|---|---|---|
| 1a `cut.at`, `cut.by` | done | 781-783 |
| 1b SIGKILL inside `lockProject` | done | 784 (`ownRef.proc?.kill()`, before `holdPlace`) |
| 1c `holdPlace` | done | 785 |
| a job between the slot and the spawn does not spawn | done | 1094 |
| 2-4 key wiped, service forgets, publish | unchanged (not touched) | — |
| 5 the route awaits `lockSettled` | not here, correctly | `lockSettled` exists nowhere; `routes/` unchanged |
| "meanwhile": exit, `cancelForLock`, `finally`, re-offer, `settled` | done | 1170-1178, 841, 980-1000, 668-680 |
| at the bound: the exit tail | done | 991-993, 1300-1306 |

### Design D.3 (every other end)

| Event | State | Where |
|---|---|---|
| the person's cancel: kill, exit awaited without bound | done | 1109; 1170 |
| destruction: kill before `setAsideAndHold`; ends at the exit | done | 795-796 |
| the library's close: kill every own process, await exits within the bound, then as before | done | 433-442 |
| the app's quit, service crash | unchanged / stage S1 | — |
| the long-lived worker crashes: no effect | done | the helper does not depend on it |
| the helper ends by itself: FAILED | done | 1186 (K15) |
| the helper cannot be started: WorkerUnavailableError, pending | done | 1097-1100, 1184 (K23) |

### D.5 and the rulings

| Point | State |
|---|---|
| D.5.1 `workerArgv`, `jobProcessEnv`, `JobProcess`, launcher, `exited`, stdin, stdout, stderr drained, `kill` | done (`job-process.ts`); the 20-line `tail` is filled but never read by anything (F12) |
| D.5.2 option, `OWN_PROCESS`, `runs`, `own`, `ownRef`, kills, `runOwnProcess`, exit tail, `processesEnded`, `settledFor`, `close` | done |
| D.5.3 `workerClientFor` | done differently: the launcher is an extra argument and `defaultWorkerProvider` builds it (not `provider.jobProcess`) |
| D.5.5 `startMediaWorker` | done |
| D.6 one offer after the unlock | done (K5; my sweep, 25 moments, one `done` and one finish each) |
| ruling b: `settledFor` covers every job of the project | done in the product (probe: an `image.proxy` job on the HTTP path is waited for), but NO test pins it (F2) |
| ruling c: SIGKILL at once, no grace | done (`job-process.ts:190-197`; K3) |
| ruling d: the HTTP path stays; service and command line use the new one | done; K22 ×3 catch M18 a, b, c by assertion. The only product callers of `WorkerClient` are `state.ts` (through `defaultWorkerProvider`, used by `main.ts`) and `media-worker.ts` (used by `apps/cli/src/worker.ts`); both pass the launcher |
| ruling e: every project | done (K19) |
| ruling f: `TRANSCRIPTION_SLOTS = 1` | done; but after a lock's bound the slot is free while the helper lives (F1) |
| other job kinds unchanged | yes: `git diff -w` shows the HTTP branch unchanged apart from its indent and `cut.ended` moved inside it |
| files outside the brief's list | `packages/library/src/index.ts` (+2, the exports `state.ts` needs) and `apps/cli/tests/stub-transcribe-worker.mjs` (named by the builder). The merge 28c4a5e..2062a30 touched only `services/media-worker/` |
| sentences a person sees | none added or changed. New internal messages ("the media helper could not be started", "gone" etc.) are mapped to existing sentences (`errors.ts:233`) or are journal codes |

## 2. Findings

### F1 — Minor (product; the coordinator may judge it Important under ruling f): the slot is given back at a lock's bound, while the helper is still alive
`runOwnProcess` returns `undefined` when the bound wins (1173) and its `finally` calls `release()` (1191). The exit tail
keeps the folder's name held until the exit, but not the slot. So a second transcription starts while the first helper,
SIGKILLed but not yet let go by the kernel, still holds its memory (a model). Evidence: `S2-rev-2-probes.log`, probe
"a lock's bound passes with the process alive": "second helper started while the first has not exited: true; live at
once: 2". Reachable only with a process the kernel does not let go (a hung network disk, D state). A fix: give the slot
back in the exit tail (at the exit), not at the bound; the price is that such a stuck helper holds every later
transcription until it exits. Needs product code and a test (K4 extended: no second start before the late exit).

### F2 — Important (tests only): ruling b (`settledFor` covers every job kind) has no test
Mutation R26 (`runs` filled only for `audio.transcribe`) is NOT caught: all 42 tests pass (`S2-rev-mut-R26.log`). The
product is right: probe "ruling b" (`S2-rev-10-ruling-b.log`) shows `settledFor` waiting the full 400 ms for a running
`image.proxy` job of the project on the HTTP path. A test: a job of another kind held by the HTTP stand-in; `settledFor`
does not resolve before its run settles.

### F3 — Important (tests only): guards without a test
Each mutation below removes a guard the builder wrote; the whole file still passes:
- R23: a failed `running` write no longer kills the helper (1143-1146); the helper then runs to its end untracked.
- R8: a `refused` frame no longer counts as the last frame (it becomes malformed, FAILED instead of INVALID_REQUEST). No
  engine test sends `refused`; the stand-in has no such mode (and on an unreadable request line it crashes with exit 1,
  where the real helper writes `refused` and exits 2).
- R21: a `done` before `accepted` is taken (the builder's section 6 names this as a deliberate rule). A helper that sends
  `done` without any `accepted` is then stored as done with no `running` line.
- R22: a `progress` before `accepted` is passed on.
- R3: the `closed` check just before the spawn (1096). Within one client it is a second guard (probe 5b: even without
  it, a waiting job never starts at a close, because `ending.abort()` wins the race), but the slot is process-wide: a
  release by another client between `closed = true` and `ending.abort()` is the case it covers. No test.
- R6: `cut.ended = true` at the exit (1172). Without it the `finally` goes into the exit tail, whose re-offer can run
  before `claimed.delete` and be passed over (the re-offer from the run's `finally` is then skipped); K5 still passes.
- R16: the `LC_` prefix of the allow-list widened to `L` (so `LD_PRELOAD`, `LD_LIBRARY_PATH` would pass); K12 and the
  `jobProcessEnv` test list no `LD_*` name.
- R5, R15 (removal from `own` and from `runs` after the end): only a leak, but no test.
A fix: one test per guard (most need a stand-in mode or a fake frame sequence); no product code.

### F4 — Important (product; = question P): the `accepted` frame's `pid` is not compared
`parseFrame` drops `pid` (`job-process.ts:117-118`); the helper's docstring says "the engine compares it". Probe
`frames: wrong-pid` (`S2-rev-2-probes.log`): `accepted` with pid 1, then `done`: the transcript is stored, journal
`queued > running > done`. See question P for where the guard goes.

### F5 — Minor (tests): tests that bite only by a time-out, and one fault that hangs the whole file
- K4 awaits `t.run` without a bound: with no bound at the lock (R19) K4 fails only by vitest's 30 s time-out, and the
  whole file then ran past 7 minutes (the slot stays taken by the stuck job and every later test waits for it).
- M17b (release not idempotent) is caught by K18 (slots) by assertion, but the module-level slot counter stays wrong
  and the whole file did not finish in 7 minutes. The slot is process-wide state shared by every test of the file;
  an `afterEach` that checks it is free (and fails loudly) would keep one fault from hanging the rest.
- M6a is caught only through "timed out waiting" (`until` in K4); M9's second test and R7 only by a time-out.
- K3's 200 ms from SIGKILL to the `exit` event is tight on a loaded machine (it passed in every run here, about 45 ms).
  The other bounds (K2 300 ms, K4 2 s plus up to 1 s, K17 1.5 s, K23 1 s, K25 300 ms) are lower bounds or wide enough.

### F6 — Minor (product): a helper that sends `done` and does not exit holds its job and the slot for ever
Probe "done-hang" (`S2-rev-2-probes.log`): after 3 s the job still runs, no second helper starts, the slot is not free;
only a kill ends it (then FAILED). The same for any hang of a helper of a plain project, or after a cancel or a
destruction when the kernel does not let the process go (no bound there, as D.3 says). With one slot this blocks every
later transcription of every project until the person cancels. The real helper exits right after its last frame, so
this needs a fault in the helper. A fix, if wanted: after a whole last frame, kill the helper if it has not exited
within `FRAMES_AFTER_EXIT_MS`.

### F7 — Minor (product): no bound on a line from the helper
A 100 MB line on standard output without a newline grew the engine's heap by 95 MB; the same on standard error by 91 MB
(`S2-rev-2-probes.log`, probes big-line, big-stderr): `readline` keeps the whole line before `LOG_LINE_MAX` cuts it.
Not proven (not run, too heavy for a shared machine): a line beyond V8's largest string would throw inside the stream's
handler. A legitimate `done` frame of a long recording is several MB, so a bound must be generous (tens of MB).

### F8 — Minor (product): the frames the engine believes
- `failed` then exit 70 is recorded with the frame's code (`TOOL_NOT_INSTALLED` in the probe), though the helper's own
  rule is that exit 70 comes with no whole last frame. Harmless (nothing stored), but inconsistent with `done`.
- `progress` 5 and -1 reach `onProgress` unchanged (probe progress-range); a `progress` whose value is a string fails the
  whole transcription (probe progress-bad). The HTTP path did not check the range either.
- `done` then `failed`, `done` before `accepted`, `done` then SIGKILL, `progress` before `accepted`: all FAILED, nothing
  stored, slot free, folder gone (probes). A grandchild that keeps standard error open: the job is done and stored; the
  stderr reader stays open until the grandchild ends.

### F9 — Minor (design question): an encrypted recording waits in the clear for the slot
The decryption into `in/` happens before the slot wait (D.1 says so). With one slot, a second transcription of an
encrypted project keeps its plain copy under `.tmp/worker-<id>/in/` for as long as the first transcription runs (K8
shows it there). A lock removes it at once (K8, my sweeps). Decrypting after the slot is granted would shorten that.

### F10 — Minor: the command line's whole-group test depends on earlier tests
Not a fault of this branch: `cli.test.ts -t "transcribe adds a transcript"` fails alone ("expected undefined to be
truthy": the captured video comes from an earlier test of its group). `S2-rev-11-cli-transcribe.log`.

### F11 — Minor: the stand-in differs from the real helper
`job-process-standin.mjs` at 2062a30: sends `accepted` with its pid only in modes `ok`, `hold`, `trapterm`; exits 0 after
its last frame (as the real one); exits 70 when its input ends, also just after its last frame (the real one then exits
0; no test depends on it); has no `refused` mode and crashes (exit 1) on a request it cannot parse (the real one: one
`refused` frame, exit 2); does not check `parent`. The command line's stub (`--one-job` mode) behaves as the real one
for `accepted`/`done`/exit.

### F12 — Minor (product): dead code
`job-process.ts:171-174` fills a 20-line `tail` that nothing reads.

### What held (no finding)
- The lock at every moment (`S2-rev-2`, `-3`, `-4`, `-5`): 100 locks at 0-300 microtasks and 120 at 0-119 immediates after
  `submit`; 80 at 0-79 microtasks, 100 at 0-594 immediates and 40 at 0-39 ms after the helper's start; a lock while
  storing; after `done` but before the exit; in the finish step. Every time: never a helper started on a locked project,
  the kill sent before `lockProject` returned, nothing plain under the library, no `worker-` name held, slot free, no
  key held, at most one `done`, nothing stored with a lock outcome. K7b's 0-11 microtasks lie inside the test seam; in
  the product there is exactly one `await` (the slot) before the synchronous check-and-spawn, so every await is covered.
- `processesEnded`/`settledFor`: resolve at once for a project with nothing, a second lock, another project; after the
  exit, not the kill (K2, my bound probe).
- Cancel and close swept at 0-29 ms (`S2-rev-5`): no live helper, slot free, nothing left. Close past a bound: about
  2 s, name held until the late exit, freed then. At close's return nothing plain is left (`S2-rev-13`).
- A destruction alone, a destruction and a lock in the same turn (both orders), with a helper that would never exit by
  itself (`S2-rev-9`): the helper dead before any overwrite, nothing plain, slot and name free.
- Start failures: missing program, not executable, a command that makes `spawn` throw: WorkerUnavailableError, pending,
  slot free, folder gone.
- No listener left on the lock stop after a success or a cancel; no unhandled rejection in any log of mine; no process
  of mine left (pgrep after every run; the `--one-job` processes seen named `S1-fix-...` and `packaging/entry.py`
  belonged to another agent and were gone later).
- Encrypted, followed from claim to store with the REAL helper (fake speech, `S2-rev-6`): the plain copy only in
  `.tmp/worker-<id>/in/` (0600) until the run's `finally`; the request (paths, `returnText`) only on the pipe; argv
  `[AO_WORKER_BIN, --one-job]` or `python -m ao_worker.one_job`; env by the allow-list (no token, passphrase, proxy,
  certificate setting, tools folder; it does pass `PATH`, `HOME`, `USER`, `LOGNAME`, `LANG*`, `LC_*`, `TZ`, the Windows
  system names, `XDG_CACHE_HOME`, `AO_MODELS_DIR`, `AO_WORKER_LOG_LEVEL`, `AO_FAKE_SPEECH_CONTROL`, and sets `TMPDIR`/
  `TEMP`/`TMP` to the job's `tmp/` and `PYTHONUNBUFFERED=1`); texts from the `done` frame into `takeTexts`/`sealTexts`,
  never logged by the engine; `returnText` never in the journal (K13). Stored sealed, nothing plain; a lock while held:
  exit 6 ms after the lock by SIGKILL, nothing plain.
- Non-root: the tests look at helpers only through `process.kill(pid, 0)` and `/proc/<pid>/stat`
  (`fr828-own-process.test.ts:70-84`, `e2e/fixtures.ts:236-248`); K12's descriptor list is the shell's own. Checked as
  user `nobody` on a non-dumpable process (`S2-rev-nondump.sh`): `stat` and `kill -0` work; `environ` and `fd` are
  refused. No product line reads `/proc` of a helper. So the branch's tests and product work for a non-root user.
- The real helper's `parent` check: the engine spawns `argv[0]` directly (no shell); the fake-speech script and the K22
  stand-ins `exec`; the real helper ran and accepted under vitest here.

## 3. Mutations

One at a time with `S2-rev-mutate.py` (apply, run one test file, `git checkout -- <file>`); logs `S2-rev-mut-<id>.log`.
File: `fr828-own-process.test.ts` unless said. "Assertion" = caught by an `expect`; "time-out" = only by vitest's 30 s or
an `until` time-out.

### The design's section H (the builder's table), repeated: 28

| # | Mutation | Caught by | How |
|---|---|---|---|
| M1 | `onLock` without the kill | K1, K1b, K2, K6, K7b, K25 | assertion |
| M1b | the kill in a microtask | K1b | assertion |
| M2 | `processesEnded` resolves at once | K2, K4, K17 | assertion |
| M3 | SIGTERM | K3 | assertion ('late') |
| M5 | the held name freed at the bound | K4 | assertion |
| M6a | no re-offer at the late exit | K4 | time-out of `until` only |
| M6b | two re-offers | K4 | assertion |
| M7 | an `await` between the check and the spawn | K7b | assertion |
| M8 | the slot wait not ended by the lock | K8, K17 | assertion |
| M9 | the cancel does not kill | K9; the interrupt test | K9 assertion ('late'); interrupt test time-out |
| M10 | the destruction does not kill | K10 | assertion |
| M11 | close does not kill | K11 | assertion |
| M12a | `AO_WORKER_TOKEN` in the allow-list | K12, jobProcessEnv | assertion |
| M12c | no own TMPDIR | K12, jobProcessEnv | assertion |
| M14a | exit code ignored | K14 done-exit-1 | assertion |
| M14b | end of output ignored | K14c | assertion |
| M14c | a frame after the last one allowed | K14 done-twice | assertion |
| M14d | malformed ignored | K14 done-twice, not-json | assertion |
| M15 | an unknown end left pending | K14 ×4, K14c, K15 | assertion |
| M16a | progress on every frame | K16 | assertion |
| M17 | two slots | K18 ×2, K8 | assertion |
| M17b | release not idempotent | K18 (slots) | assertion (`-t K18`); the whole file then hangs past 7 min (F5) |
| M18a | service default provider without the launcher | service K22 | assertion |
| M18b | `startMediaWorker` without the launcher | K22 (command line) | assertion |
| M18c | `workerClientFor` drops the launcher | service K22 ×2 | assertion |
| M24 | `exited` only on `exit` | K23 ×2 | assertion ('late') |
| M25 | standard error not read | K24 ×2 | assertion ('blocked'/'late') |
| M26 | `settled` at the start of `finally` | K25 | assertion |

### My own: 27 (R1 to R27)

| # | Mutation | Caught? |
|---|---|---|
| R1 | spawn check without `endedBy()` | NOT caught (equivalent: `stop` covers the lock and destruction stops) |
| R2 | close does not wait for the exits | K11, assertion |
| R3 | no `closed` check before the spawn | NOT caught (F3) |
| R4 | `ownRef.proc` never set | K1, K1b, K2, K4, K6, K7b, K10, K25; assertion (plus time-outs) |
| R5 | never removed from `own` | NOT caught (leak only) |
| R6 | `cut.ended` not set at the exit | NOT caught (F3) |
| R7 | the slot never given back | K18 (engine), time-out only |
| R8 | `refused` not a last frame | NOT caught (F3) |
| R9 | `startFailed` not WorkerUnavailableError | K23, assertion |
| R10 | `running` written after a lock | K6, assertion |
| R11 | `await recording` removed | NOT caught (the journal queue orders the lines anyway) |
| R12 | `FRAMES_AFTER_EXIT_MS = 0` | K16, K19, assertion |
| R13 | the bound armed without a lock | 24 tests; assertion and time-outs |
| R14 | `processesEnded` for every project | K17, assertion |
| R15 | never removed from `runs` | NOT caught (leak only) |
| R16 | allow-list prefix `LC_` widened to `L` | NOT caught (F3) |
| R17 | no `closed` check after a non-clean end | K11, assertion |
| R18 | an aborted slot waiter stays queued | K18 ×2, K8; assertion and time-outs |
| R19 | no bound at a lock | K4, time-out only; whole file past 7 min (F5) |
| R20 | `settledFor` for every project | K17, assertion |
| R21 | `done` taken before `accepted` | NOT caught (F3) |
| R22 | `progress` taken before `accepted` | NOT caught (F3) |
| R23 | a failed `running` write does not kill | NOT caught (F3) |
| R24 | standard input ended after the request | K1, K3, K8, K10, K11, K17, K18, K20; assertion and time-outs |
| R25 | no exit tail at the bound | K4, time-out of `until` |
| R26 | `runs` only for transcriptions | NOT caught (F2) |
| R27 | `LD_PRELOAD` added to the child's env | jobProcessEnv, assertion |
| R3 again in probe 5b | close with a waiting job | B never starts with or without the check (`S2-rev-8`) |

NOT caught: R1 (equivalent), R3, R5, R6, R8, R11 (equivalent), R15, R16, R21, R22, R23, R26.

## 4. The tests

- They assert what their names say, with these limits: K11's "a job waiting for the slot never starts" holds even
  without the `closed` check (R3); K22 (service, command line) read an absent `http-requests` file as "" (the stand-in's
  report proves the launcher, so they still bite: M18 a, b, c); K1's `heldTemp.has(workDirs()[0] ?? "none")` is empty
  when the folder is gone, but the next line checks that.
- K7b sweeps 0-11 microtasks inside the `beforeSpawn` seam: it covers both sides of the check-and-spawn; my wider sweeps
  found nothing more.
- No test depends on a fixed sleep to pass; they wait on events with bounds. K3's 200 ms is the tightest (F5).
- Runs here: `fr828-own-process.test.ts` 42 passed in 12.9 s (`S2-rev-1-baseline.log`); service
  `fr825-service-lock.test.ts` 10 passed in 17 s (`S2-rev-12-svc-lock.log`). No test failed by a time-out that I then
  called a failure (none needed a second run).

## 5. Runs that started the worker's Python

Every command carried `ORT_DISABLE_TELEMETRY=1`, which does NOT reach the helper (`jobProcessEnv`) or the worker
(`workerEnv`). The real helper (fake speech) was started by: K20 in `S2-rev-1` and in each whole-file mutation run of
`fr828-own-process.test.ts` (about 45 runs, K20 about 0.4-0.6 s each); my probe `S2-rev-6` (three helper starts, under
1 s in all). The long-lived real worker was not started by me (the service K22 and command-line K22 use Node stand-ins;
my `cli.test.ts -t` run stopped before any command started a worker). The capture group of `cli.test.ts` was not run.

## 6. What I could not check

- Windows (`child.kill()` without a signal) and macOS (no `parent` check there, no `/proc`): not run.
- The e2e specs; `lock-mid-read.test.ts` (forbidden); the command line's capture group (starts the real worker and the
  real speech library for far longer than 9 s).
- A line beyond V8's largest string (F7); the memory of `AbortSignal.any` on the long-lived `ending.signal` over
  thousands of transcriptions.
- That the packaged program does not fork (PyInstaller one-folder) so that its pid is the started one: the S1 smoke test
  compares it on the runner.

## 7. Questions for the coordinator

**P. The guard on the `accepted` frame's `pid`.** (a) Build it: `parseFrame` keeps `pid` (`job-process.ts:117`,
`{ event: "accepted", pid: o.pid }`, and the type gets `pid: unknown`); in `runOwnProcess`'s reading loop, in the
`accepted` branch (worker-client.ts 1140), BEFORE the `running` line: if `e.pid !== proc.pid` (also when it is missing
or not a number), set `malformed = true`, call `proc.kill()` and write no `running` line; the run then ends at the exit
through the existing last line (1186) as `WorkerJobError("FAILED")`, which the screen shows as "The transcription could
not be finished, and nothing was saved. Try again.". The fake launcher and the stand-in modes must then send the pid.
Test: stand-in modes "wrong pid" and "no pid" that HOLD after `accepted` (so only the kill can end them): FAILED,
journal `queued > failed FAILED` (never `running`), the helper dead when `submit` rejects, nothing stored, slot free;
mutation "guard removed" must fail it by assertion. (b) Record it as WorkerUnavailableError (pending, tried again at
each start). (c) No guard. **Recommendation (a)**: the protocol promises the comparison; on Linux the helper's own
`parent` check already turns a wrapper into exit 70 and FAILED, so (a) makes macOS behave the same; (b) would retry a
broken build silently for ever. Evidence: probe `wrong-pid` stored a transcript (F4).

**T. `ORT_DISABLE_TELEMETRY=1` in the helper's environment.** Put it in `jobProcessEnv`'s returned object AFTER the
spread of `out` (`job-process.ts:59`: `{ ...out, TMPDIR: …, TEMP: …, TMP: …, PYTHONUNBUFFERED: "1",
ORT_DISABLE_TELEMETRY: "1" }`), and do NOT add the name to `JOB_ENV_NAMES`: then a parent's `ORT_DISABLE_TELEMETRY=0`
(any letter case) is never copied and cannot override it, and on Windows no second spelling of the name can reach the
child. Pin it in two tests: the `jobProcessEnv` unit test with input `{ ORT_DISABLE_TELEMETRY: "0",
ort_disable_telemetry: "0" }` expecting exactly one key `ORT_DISABLE_TELEMETRY` with "1"; and K12 (launcher) with the
parent's env set to "0", the stand-in's report showing "1". The same is needed in `workerEnv` (worker-client.ts, the
long-lived worker's list) with a test in `worker-env.test.ts`. Setting it also in the helper's Python before any import
would be a second line of defence (stage S1's file).

**A. The slot after a lock's bound (F1).** (a) Give it back at the exit (in the exit tail): ruling f holds always; a
helper the kernel never lets go blocks later transcriptions until it does. (b) Keep it as built (given back at the
bound) and say so in the design. **Recommendation (a)**, with the K4 test extended; the case is rare and a blocked queue
is visible, two models in memory are not.

**B. A helper that sends its last frame and does not exit (F6).** (a) Kill it when no exit follows within
`FRAMES_AFTER_EXIT_MS` after a whole last frame; (b) leave it (only a faulty helper does this). **Recommendation (a)**:
one timer, and with one slot a stuck helper otherwise blocks every project.

**C. Decrypt after the slot (F9).** (a) Move the decryption after `acquireSlot` (a plain copy exists only while its own
helper runs); (b) keep D.1's order. **Recommendation (a)** for encrypted projects, in the next stage, if the
coordinator wants the shorter plain life; it changes K8's description.

**D. The guards without tests (F2, F3).** The fixer adds a test for each, including ruling b's. No product change.
