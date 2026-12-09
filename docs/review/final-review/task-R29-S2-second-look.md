# R29 stage S2: second look at the fix round (0fe7e9c..b7c9d7b)

**Verdict: READY WITH FIXES.** Nothing Critical. The product mends hold. I found no reachable leak of the slot and no
order in which two helpers live at once. Four guards of the fix round have no test (Important, tests only). Point 8 is
a product question, and I recommend a small change there (Minor).

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/rehearsal`, branch `r29-s2-own-process`.
At the start: HEAD b7c9d7b, `status --short` empty. At the end: HEAD b7c9d7b, `status --short` empty, no `zz-` file left.
Logs, the probe source, the mutation runner and its table are in the scratch folder
`/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29/` (all `S2-look-*`).
The probe ran in the worktree as `packages/library/src/zz-S2-look-probe.test.ts` and was removed by name right after
its run. Its source is kept as `S2-look-probe-full.ts`.

Runs (foreground, one at a time):
- `S2-look-1-baseline.log`: `fr828-own-process.test.ts` and `worker-env.test.ts`, 65 passed, 12.4 s.
- `S2-look-2-typecheck.log`: the package's typecheck, exit 0.
- `S2-look-3-probes.log`: my probe, 11 passed, 22 s.
- `S2-look-mut-*.log`: 22 mutations, summarised in `S2-look-mut-batch1.txt` to `-batch5.txt`.

No test failed by a time-out, so none needed a second run.

## 1. The ruled points

Line numbers are in `worker-client.ts` (WC) and `job-process.ts` (JP) at b7c9d7b.

| Point | State | Where / my evidence |
|---|---|---|
| P | built as ruled | WC 1157-1165: the pid must be a number equal to `proc.pid`. Otherwise the run is malformed, `decided` is set, the helper is killed, no `running` line is written, and the run ends FAILED (WC 1214). The pid as a string, 0, negative, a fraction or missing is refused. If `proc.pid` is undefined, every pid is refused (that happens only when the start failed). Mutation P1 (a missing pid taken) is caught by assertion. Mutation P2 (`decided` not set) is NOT caught, see I4 |
| T | built as ruled | JP 52-62 holds `withTelemetryOff`. JP 74 is `jobProcessEnv`. WC 1882 and 1896 hold the long-lived worker's env. That is one function, and the name is not on `JOB_ENV_NAMES`. A grep finds no other spelling in product code. Apart from the forced key, the helper's environment is unchanged (the jobProcessEnv test pins the whole object). Mutation T1 is caught by assertion (4 tests) |
| A | built as ruled | WC 1198 `boundWon`, WC 1220-1222 the hand-over, WC 997-1000 the exit-tail branch, WC 1332-1337 `release?.()` at the exit. My probes L1 to L6 hold. Mutations A1, A2 and A3 are caught by assertion (K4, and the afterEach check fails loudly) |
| B | built as ruled; tested only for `done` | WC 274 holds the constant. WC 1143-1147 is `lastFrame()`, armed by a taken `done` (1187) or a `failed`/`refused` (1191), and cleared at 1217. Mutations B1 and B4 are caught. B2 and B3 (no timer after `failed` or after `refused`) are NOT caught, see I1 |
| R | built as ruled | K14 `done-exit-70` and `done-signal`. Mutations C1 and C2 (`clean` takes another exit code, or 70) are caught by assertion |
| F7 | built as ruled; two guards untested | JP 126-180 `readLines`, JP 250-262 the frame bound and the kill, JP 265 the standard error bound. The probe measured both (section 5). Mutations F1, F4, F6 and F8 are caught. F2 (an overlong line not marked malformed) and F5 (standard error unbounded) are NOT caught, see I2 and I3 |
| F5 | built; one product seam | `resetSlotsForTest` (JP 340) and the generation (JP 298-323). The afterEach check FAILS before it resets: in the logs of A2 and A3, "the transcription slot was not free after the test" stands next to K4's assertion. K4's waits are bounded. K3's bound is 1 s |
| F11 | built as ruled | The stand-in: `refused` and exit 2 for an unreadable line; a `refused` mode; its pid in every mode except `wrong-pid` and `no-pid` (grep, 17 `accepted` frames); after its last frame an end of input exits with that frame's code. Two tests spawn it directly |
| F12 | built | `LOG_TAIL` and `tail` are gone; `node:readline` is no longer imported |
| F8, F9, F10 | unchanged, as ruled | the diff touches none of them |
| D | built; R5 and R15 without a test, rightly | see point 11 |

## 2. Findings

### I1 — Important (tests): B's timer after `failed` and after `refused` has no test
Mutations B2 (`failed` arms no timer) and B3 (`refused` arms no timer) both pass with 60/60
(`S2-look-mut-B2-failed-no-timer.log`, `S2-look-mut-B3-refused-no-timer.log`). The product is right: probe L7 shows a
`failed` frame, then no exit, then exactly one kill after the seam's 200 ms (`S2-look-3-probes.log`, line "LOOK L7").
A fix: two more stand-in modes, `failed-hang` and `refused-hang`, used in the `B:` test's pattern. Each is killed, the
job ends with the frame's code, and the slot is free.

### I2 — Important (tests): the `malformed` mark of an overlong frame has no test
Mutation F2 (the launcher kills at the bound but does not push `malformed`) passes 60/60
(`S2-look-mut-F2-overlong-not-malformed.log`). The kill alone does not cover every order. Take a helper that sends a
whole `done`, then a line just over the bound, then exits 0 with the last bytes already in the pipe. The kill then
lands on a process that is already gone, the cut line is never parsed, and without the mark the run is "clean" and the
`done` is stored. With the mark it is FAILED, as ruled. A fix: a stand-in mode that writes `accepted`, `done`, then
bound + a few bytes without a newline, then exits 0 (with `frameMaxBytes` small). The test expects FAILED and nothing
stored.

### I3 — Important (tests): the bound on standard error has no test
Mutation F5 (`readLines(child.stderr!, Infinity, …)`) passes 60/60 (`S2-look-mut-F5-stderr-unbounded.log`). The
product is right (section 5: 300 MB on standard error, the peak in the engine +47 MB rss, transient). A fix: make the
bound a launcher option, as `frameMaxBytes` is (`logLineMaxBytes`, tests only), and add a unit-level test. Or test it
through `onLog`: a line of 100 KB arrives as one call of at most `LOG_LINE_MAX` characters, and the reader's own
buffer never holds more than the bound. The first part alone does not catch F5, because the slice still cuts it. So
the test needs the option, or a test of `readLines` with `LOG_LINE_BYTES` exported.

### I4 — Important by the severity rule, small in effect (tests): P's `decided = true` has no test
Mutation P2 passes 60/60 (`S2-look-mut-P2-no-decided.log`). Without `decided`, a helper that writes `accepted`
(wrong pid) and then `accepted` (its own pid) in one chunk is killed, but the second frame is already in the queue.
It is taken, and a `running` line is written. That breaks ruling P ("no `running` line"). The outcome is still FAILED,
because `malformed` is set. A fix: a fake-launcher test that pushes both frames at once and expects the journal
exactly `queued`, `failed FAILED`.

### M1 — Minor (product; point 8): a malformed frame does not kill the helper
Probe L8: a fake helper sends `done` before any `accepted` and then hangs. After 1.5 s the run still holds the slot,
nobody has killed the helper, and B's timer is not armed, because that `done` is not a taken last frame. See section 4
for the recommendation.

### M2 — Minor (product, judged by reading only): the development launch on Windows would fail ruling P
On Windows, a venv's `Scripts\python.exe` is a small launcher that starts the base interpreter as a CHILD process. The
helper's `os.getpid()` would then differ from the pid `spawn` returns, and every transcription from a development
checkout on Windows would end FAILED. Linux: `.venv/bin/python` is a symlink (seen here: `python3.13 ->
/usr/local/bin/python3.13`), so the pid is the same, and K20 with the real helper passes. macOS (framework or Homebrew
Python): the stub `exec`s, so the pid is kept. The packaged program is a PyInstaller one-folder build (`ao-worker.spec`:
`EXE(exclude_binaries=True)` plus `COLLECT`, no one-file mode), and its bootloader runs Python in the same process.
`entry.py` calls `one_job_main()` in-process. So the packaged program on all three systems, and development on Linux
and macOS, keep the pid. Windows comes after Phase 1 (SPEC 696), so this is Minor and for later. Not run here.

### M3 — Minor: a standard error line can now hold a lone "\r"
`readLines` splits only at "\n" (probe: `"a\rb\n"` gives one line `a\rb`), whereas `readline` also split at "\r". The
only user of `onLog` is the command line under `AO_DEBUG`, which writes the line to the terminal after `[worker] `
(`apps/cli/src/worker.ts:8`). The service passes no `onLog` (`server.ts:221`, `defaultWorkerProvider()`). Nothing reads
standard error for its meaning. A "\r" can make a debug line overwrite its own prefix on a terminal. A fix, if wanted:
replace "\r" with a space before `onLog`.

### M4 — Minor (tests): K4's "no second helper" check waits a fixed 300 ms
That is a negative check. It never fails by chance, but on a very slow machine a regression could start the second
helper after the 300 ms and go unseen. It still caught A1, A2 and A3 here.

### M5 — Minor (product): memory near the frame bound
As designed, an overlong standard output line holds up to 128 MiB before the kill. Measured: peak +135 MB rss and
+135 MB arrayBuffers, then SIGKILL and FAILED. A legitimate frame just under the bound is copied once more by
`Buffer.concat`, then turned into a string and parsed, so its transient peak is a few times 128 MiB. That is
acceptable for a bound meant never to be reached. Only noted.

### M6 — Minor: an `error` event on the helper's pipes
`readLines` adds no `error` listener. The code before (readline) added one on the input but re-emitted it on its
interface, which had none. With Node 22.23.4 a destroyed stream crashes the process in both cases (two `node -e`
checks: "readline case: uncaught: boom-rl", "data-listener case: uncaught: boom-data"). So nothing changed. A read
error on a local pipe is practically unknown on Linux and macOS. One difference: after an `error`, `readLines` never
calls `end`, so the run waits the existing 1 s (`FRAMES_AFTER_EXIT_MS`) after the exit instead of seeing `eof`. Not
stuck. A fix, if wanted: one listener per pipe that ends the reader (`end`).

### M7 — Minor: a line of exactly the bound ending in "\r\n" counts as overlong
The probe shows `crlfAtBound` cut. The "\r" is counted before it is dropped. This is harmless at 128 MiB.

## 3. Point 2 (the slot can never be leaked) and point 3 (never two helpers)

**Reading.** `boundWon` is true only when `armBound` fired, and `armBound` acts only when `cut.by === "lock"` (WC 1124).
`onLock` runs first, because it is registered on `lockStop` before `armBound` (WC 816 before WC 1128). `onDestroy`
returns at once when `cut.at` is set (WC 798), so after a lock `leftInPlace` stays false. A destruction first sets
`cut.by = "destroy"`, so the bound is never armed: the run waits for the exit without bound and releases after it.
When `boundWon` is true, `cut.posted` is true (WC 1117), `cut.ended` is false (only WC 1200 sets it on this path), and
`ownRef.proc` is set. So the caller's `finally` always takes the exit-tail branch (WC 997). Its catch never throws
before the `finally`, because the transition is `.catch`ed.

Between the race and runOwnProcess's `finally` nothing can throw: `recording` is caught, and after `boundWon` comes
only `return undefined`. Before the race, only the test seam `afterSpawn` can throw. A start that failed resolves
`exited` (`error` with no pid, JP 226-228), or `spawn` throws (WC 1110), with `boundWon` false and no process. The
`exitTail` releases at the exit whether or not the client is closed. The slot is module state, and a new client (a
library closed and opened again) waits for the old helper's exit.

On every other path the slot is released only after `exited` resolved, so the helper is gone:
- the cancel: kill, then the exit awaited without bound;
- the destruction;
- the close: `runOwnProcess` keeps awaiting the exit without bound; only `close()` itself returns at its bound;
- P's kill, F7's kill, B's kill.

**Probes** (`S2-look-3-probes.log`, with a fake whose kill does not end it, released by hand):

| # | Order | Result |
|---|---|---|
| L1 | lock, bound, a second job of another project, close, late exit | slot held after the bound and after the close; no second helper started before the exit; slot free after the exit; most live: 1 |
| L2 | the caller's cancel and the lock in the same turn, late exit | CANCELLED; slot held until the exit, free after |
| L3 | close while the lock's bound runs | close took 2001 ms; slot held until the exit, free after |
| L4 | close first, then a lock | the bound wins; slot held until the exit, free after |
| L5 | lock, bound, unlock, lock again, close, a NEW client of the same repo | the new client's helper is not started before the old exit (0), it starts after (1); slot free at the end |
| L6 | a last frame (`done`), then a lock before the exit timer | the timer is cleared (2 kills, both the lock's); slot held until the exit |
| L7 | `failed`, then no exit (B's timer at 200 ms) | one kill; not settled and slot held until the exit; free after |

The fixer's probe for the case "a destruction and a lock in the same turn" (`S2-rev-9`) was not rerun. By reading
(above), a destruction after a lock cannot reach any branch but the exit tail.

**Answer.** I found no reachable order that leaks the slot, and none that starts a second helper before the first has
exited. The one accepted price remains: a helper the kernel never lets go holds every later transcription in the
process.

## 4. Point 8: should every malformed frame kill the helper? Recommendation: yes

The real helper cannot send the engine a malformed line and still deserve to go on:
- Its frames go to a private copy of fd 1.
- fd 1 itself becomes fd 2 (`one_job.py` 229-230), so a library's stray print, Python or C, lands in the logs.
- Every frame is `json.dumps(..., ensure_ascii=True)`.
- Progress is clamped to 0-1 (`jobs.py:121`) and rounded, so it is never NaN.
- `accepted` comes before any other frame except `refused`.
- After its last frame it calls `_exit(0)` at once (`send_last_frame`).

The only malformed line it could plausibly write is a last frame holding a NaN (for example `durationSec`, since
`json.dumps` allows NaN), and it exits right after that anyway.

Killing therefore changes no outcome: a malformed run is already FAILED. What it does change is that a faulty helper
no longer holds the one slot for every project. It also makes the rule the same as for P and F7.

Suggested change (product, small): in the reading loop, wherever `malformed = true` is set, also call `proc.kill()`,
and in the launcher on a `{ event: "malformed" }` from `parseFrame`. That covers:
- not JSON or an unknown event;
- `progress` or `done` before `accepted`;
- a second `accepted`;
- anything after the last frame.

Tests: L8's case (`done` before `accepted`, then hold) expects the helper killed, FAILED and the slot free.

## 5. Points 4, 5, 6, 7, 9, 10, 11, 12

- **4 (B's timer).** It starts at the first TAKEN last frame. `refused` and `failed` before `accepted` arm it, which is
  right for `refused`. A `done` before `accepted` arms nothing (M1). A second last frame does not restart it (WC 1144).
  It is cleared in the `finally`. After the kill, the outcome follows the rules: a `done` is FAILED, and a `failed`
  keeps its code (L7: INTERNAL, F8 as accepted).
  A healthy helper needs no time after its last frame. `done` and `failed` end in `_exit(0)` right after the flush, and
  the timer starts only when the engine has the whole frame. `refused` ends with `return 2` and an ordinary
  interpreter exit before any heavy import. 10 s is ample.
- **5 (`readLines`).** Probe "LOOK readLines" covers:
  - newline as a chunk's first or last byte: fine;
  - "\r\n" split over two chunks: "\r" dropped;
  - a "€" split over two chunks: whole; cut at the bound: U+FFFD, and only in a cut line, which standard output never
    parses;
  - empty lines kept; a last line without newline given;
  - a line of exactly the bound: whole; bound + 1: cut;
  - two overlong lines: `overflow` called twice, once per line, then the next line is whole;
  - empty input: `end` once.

  Memory, measured with a `node -e` helper writing 300 MB without a newline:
  - on standard error: peak +47 MB rss and +37 MB arrayBuffers. These are in-flight chunks, not held: one log line of
    2000 characters, the stream drained to the end, the helper never blocked.
  - on standard output: peak +135 MB, then SIGKILL, run FAILED.

  The `error` event: M6.
- **6 (P in the real launches).** M2. The pid as a string, 0, negative, a fraction or missing is refused by the
  `typeof`/`!==` test. If `proc.pid` is undefined (no process), every pid is refused.
- **7 (T).** Holds, see section 1. The CLI stub and the service K22 stand-in `exec` the stand-in, so they keep the pid.
- **9.** M3. Nothing parses the helper's standard error. A log line holds at most `LOG_LINE_MAX` characters, as
  before (8000 bytes is at least 2000 UTF-16 units of any text), but it can now contain "\r".
- **10 (test seams).** `beforeSpawn`, `afterSpawn` and `exitAfterLastFrameMs` are read only under NODE_ENV "test".
  Even then they are undefined unless test code sets them, so a user whose environment holds NODE_ENV=test gets the
  product behaviour. With no reset, the generation never changes, and `release` is as before. `resetSlotsForTest`
  throws outside "test" and is not exported from `index.ts`. `frameMaxBytes` is reachable through the exported
  `defaultJobProcessLauncher`, but no product code passes it (`state.ts:144`, `media-worker.ts:58` pass only
  `onLog`). Mutation B5 (the seam read outside "test") and G1 (no generation check) cannot be seen by tests that run
  under "test" with no reset: equivalent there, and harmless in the product.
- **11 (the tests).** Each new test asserts what its name says. None passes by a fixed sleep, except K4's negative
  300 ms (M4) and R3's 50 ms, which only lets the job reach its wait. The afterEach check throws before it resets, and
  the reset only frees the slot, so a leak cannot be hidden: it fails that test loudly (A2 and A3 logs).
  R5 and R15: true, nothing that exists shows them. `processesEnded` and `settledFor` over a leaked entry wait on
  promises already settled. The leak costs one small object per transcription for the client's life: harmless.
- **12.** `git diff --stat 0fe7e9c..b7c9d7b` names only the four files. Nothing under `services/` or `apps/` changed.
  `onLock`, `onDestroy`, `close()`, the HTTP path and the other job kinds are unchanged apart from `ownRef`'s type,
  one comment and the extra argument of `exitTail`. The order at a lock, a cancel, a destruction and a close is the
  builder's (report section 2), with only A's slot moved to the exit and the new kills of P, B and F7.

## 6. Mutations (one at a time, whole file `fr828-own-process.test.ts`, restored by `git checkout -- <file>`, status clean after each batch)

| # | Mutation | Result | Test / log |
|---|---|---|---|
| P1 | pid guard accepts a missing pid | assertion | P (no-pid) `expected true to be false`; `S2-look-mut-P1-missing-pid-ok.log` |
| P2 | the guard does not set `decided` | NOT caught | `S2-look-mut-P2-no-decided.log` (I4) |
| T1 | `withTelemetryOff` out of `jobProcessEnv` | assertion | K12, R16, T, jobProcessEnv; `S2-look-mut-T1-off.log` |
| A1 | `boundWon` always false | assertion | K4 `length of 1 but got 2`; `S2-look-mut-A1-boundWon-false.log` |
| A2 | `release?.()` out of the exit tail | assertion | K4 `length of 2 but got 1`, plus afterEach "slot was not free"; `S2-look-mut-A2-tail-no-release.log` |
| A3 | `ownRef.release` never set | assertion | K4 as A2; `S2-look-mut-A3-ref-never-set.log` |
| B1 | no timer after `done` | assertion | B `'late'`; `S2-look-mut-B1-done-no-timer.log` |
| B2 | no timer after `failed` | NOT caught | `S2-look-mut-B2-failed-no-timer.log` (I1) |
| B3 | no timer after `refused` | NOT caught | `S2-look-mut-B3-refused-no-timer.log` (I1) |
| B4 | the timer kills nothing | assertion | B `'late'`; `S2-look-mut-B4-timer-kills-nothing.log` |
| B5 | the seam read outside NODE_ENV "test" | NOT caught (cannot be seen under "test") | `S2-look-mut-B5-seam-outside-test.log` |
| B6 | the exit timer not cleared | NOT caught (equivalent: a kill of an exited child is a no-op) | `S2-look-mut-B6-timer-not-cleared.log` |
| F1 | an overlong frame does not kill | assertion | F7 engine `'late'`; `S2-look-mut-F1-overlong-no-kill.log` |
| F2 | an overlong frame not marked malformed | NOT caught | `S2-look-mut-F2-overlong-not-malformed.log` (I2) |
| F3 | a cut line parsed as a frame | NOT caught (nearly equivalent: a cut line is almost never valid JSON) | `S2-look-mut-F3-cut-line-parsed.log` |
| F4 | the frame bound off by one | assertion | F7 reader; `S2-look-mut-F4-bound-off-by-one.log` |
| F5 | standard error unbounded | NOT caught | `S2-look-mut-F5-stderr-unbounded.log` (I3) |
| F6 | the dropped "\r" kept | assertion | F7 reader `'abc\r'`; `S2-look-mut-F6-cr-kept.log` |
| F8 | a last line without newline dropped | assertion | F7 reader; `S2-look-mut-F8-last-line-dropped.log` |
| G1 | the generation check out of `release` | NOT caught (only matters after a reset) | `S2-look-mut-G1-no-generation-check.log` |
| C1 | `clean` with any exit code | assertion | K14 (done-exit-1, -70, -signal), B; `S2-look-mut-C1-any-exit-code.log` |
| C2 | `clean` also with exit 70 | assertion | K14 done-exit-70; `S2-look-mut-C2-exit-70-ok.log` |

22 mutations: 13 caught by assertion, none only by a time-out, 9 not caught. Of those 9, I1 to I4 cover B2, B3, F2,
F5 and P2. B5 and G1 cannot be seen under test, B6 is equivalent, and F3 is nearly equivalent.

## 7. What I could not check

- Windows and macOS: not run. M2 is judged by reading.
- The packaged one-folder program's pid: not built here. By reading, the bootloader runs in the same process.
- The command line's K22 and the service's `fr825-service-lock.test.ts`: not run (not in my list). Their stand-ins
  `exec` the library's stand-in, which sends its own pid.
- A line beyond V8's largest string: unreachable now, because the bound is 128 MiB.
- The fixer's destruction probes were not rerun. Point 2's destruction orders are judged by reading.
- The worker's Python was not started by me except through K20 in the whole-file runs. Every one of those runs
  carried `ORT_DISABLE_TELEMETRY=1`.

Processes: at the end `ps` showed no vitest, stand-in or `node -e` helper of mine. One `./.venv/bin/python
packaging/entry.py --one-job` (parent: `FR872s-smoke.py` in the `fr-821` worktree) belonged to another agent and was
left alone.

## 8. Questions for the coordinator

1. **I1 to I4 (tests only).** Should the fixer add the four tests: `failed-hang` and `refused-hang`; `done` plus an
   overlong line plus exit 0; a bound option for standard error with a test; two `accepted` frames in one chunk?
   **Recommendation: yes**, one tests-only commit. No product change.
2. **Point 8.** Should every malformed frame kill the helper at once? **Recommendation: yes** (section 4): one
   `proc.kill()` beside each `malformed = true`, plus a test for L8's case. It changes no outcome and frees the slot.
3. **M2 (Windows development launch).** **Recommendation:** record it as a list entry for the Windows stage. One way:
   on win32, start the base interpreter (`sys._base_executable`, found once at setup) with the venv's `site-packages`
   on the path, instead of the venv's launcher. Nothing now.
4. **M3 ("\r" in debug log lines).** **Recommendation:** replace "\r" with a space before `onLog` in the same tests
   commit's product neighbour, or leave it (debug output only). I would leave it.
