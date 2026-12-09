# Fix report: round 29, stage S1 (`ao-worker --one-job`)

Fixer's report. Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-825`, branch `r29-s1-one-job`.
At the start: HEAD b448e4e, branch r29-s1-one-job, `status --short` empty (checked). At the end: HEAD **52c0719**,
six commits on b448e4e, not pushed. Logs and scripts: `<scratch>` =
`/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29/`, files `S1-fix-*`.
My scripts: `S1-fix-mutate.py` (one text replacement, one test file, the file's exact earlier bytes written back),
`S1-fix-smoke.py` (the smoke test's one-job part against the source program), `S1-fix-worker-forking-mac` (a
stand-in launcher, see F7).

## Each ruled point

| Point | Status | Commit |
|---|---|---|
| F1 hardening before the request is read | **done** (tests only) | e2a29e4 |
| F2 exit code agrees with the last frame | **done**, the lock way the ruling describes | c3ceb68 |
| F3 any parse error is refused | **done** | c331e8d |
| F4 README and docstring text | **done** (text only; nothing turned off) | 9378a9f (the F7 commit, which also touches the README) |
| F5 a helper that ends without a last frame fails at once; no unmeasured number | **done** (smoke test only) | 52c0719 |
| F6 three kills (i) (ii) (iii) | **done differently in one word**: see "value above 0" below | 52c0719 |
| F7 pid in `accepted`, compared in (a), (b), (c) | **done** | 9378a9f |
| F8 R35, R36, J10 assertion, J5 bound 5 s | **done** (tests only); R31, R33, R40-R42 left as ruled | e2a29e4 |
| Question C `PR_SET_DUMPABLE 0` | **done** | 10c8fcb |

Commits (`git log --oneline -9`):
```
52c0719 media worker smoke test: one-job checks end at once, and kill at three named moments
9378a9f media worker: the one-job helper names its own pid; the smoke test compares it
10c8fcb media worker: the one-job helper is not dumpable on Linux
c3ceb68 media worker: the one-job helper's exit code agrees with its last frame
c331e8d media worker: a request line that cannot be parsed for any reason is refused
e2a29e4 media worker tests: hardening before the request, read errors, the fixture's one argument
b448e4e media worker: `ao-worker --one-job`, its smoke checks and the fake-speech script
26d2d60 media worker: one transcription in a process of its own (ao_worker.one_job)
5fd4c82 media worker: move the body of a job's run into jobs.execute
```
Files changed against b448e4e (added/removed lines): `services/media-worker/ao_worker/one_job.py` +57 −15,
`packaging/smoke_test.py` +119 −35, `README.md` +22 −9, `tests/test_one_job.py` +237 −16. Nothing else.

## Tests only: F1 and F8 (e2a29e4)

- **F1** `test_one_job_hardening_runs_before_the_request_is_read`: the helper starts with core files allowed; a
  prelude wraps `one_job.read_request` to record `getrlimit(RLIMIT_CORE)` and (Linux) `PR_GET_PDEATHSIG` at the
  moment the request is read, before any byte of it; no request is sent; then standard input is closed (exit 70).
  Works on every POSIX system (no `/proc`). Reviewer's mutation R11 (harden moved after the request): **caught**,
  `AssertionError: core files still allowed while the request is read: {'core': [-1, -1], 'pdeathsig': 0}`
  (`S1-fix-3-mut-R11.log`).
- **R35** `test_a_read_error_on_the_life_line_before_the_request_is_its_end`: a folder put on descriptor 0 once
  Python runs (Python refuses to START on a folder: "init_sys_streams: <stdin> is a directory", seen in my first try,
  `S1-fix-1-tests-F1-F8.log`), so `os.read` fails with EISDIR: exit 70, nothing on stdout, no traceback. R35
  **caught**: `assert 1 == 70` with the traceback (`S1-fix-3-mut-R35.log`). I also added
  `test_a_read_error_on_the_life_line_while_running_is_its_end` for the same guard in `watch_life_line` (my mutation
  R35b, its `try/except OSError` removed): **caught**, `assert 1 == 70` (`S1-fix-3-mut-R35b.log`).
- **R36** `test_the_fake_speech_script_runs_the_helper_only_for_exactly_one_job`: `ao-worker --one-job extra` with a
  request line: no `accepted`, exit 2 (the long-lived worker refuses the line as a token). R36 **caught**:
  `assert 70 == 2` (`S1-fix-3-mut-R36.log`; under the mutation the helper runs and, its input closed by
  `communicate`, exits 70 before `accepted`).
- **J10**: `Helper.frames()` now asserts that every stdout line is one JSON object, with a plain message. R07
  (`dup2(2, 1)` removed) is now caught by that assertion: `AssertionError: lines on standard output that are not
  frames (one JSON object each): ["a library's own line", 'another stray line']` (`S1-fix-3-mut-R07.log`).
- **J5** bound 1.0 s -> 5.0 s, with a comment.
- R31, R33, R40, R41, R42: nothing done, as ruled.

## Product mends

### F3 (c331e8d)
- Change: `parse_request`: `except ValueError:` -> `except Exception:` around `json.loads` (1 line). The message is
  the existing fixed text "the request must be one JSON object on one line".
- Test first: `test_a_request_that_cannot_be_parsed_for_any_reason_is_refused` [deep nesting] (200 000 `[` then `]`,
  0.4 MB) and [deep nesting in params] (the same inside a valid request's `params`): ONE `refused` frame equal to
  `{INVALID_REQUEST, <fixed text>}`, exit 2, no "Traceback" in stderr, the recording's name word not in stdout or
  stderr, no handler called.
- First failure (`S1-fix-4-F3-red.log`): both cases `AssertionError: Traceback ... RecursionError: maximum recursion
  depth exceeded while decoding a JSON array from a unicode string` / `assert 1 == 2`.
- Green: 43 passed (`S1-fix-5-F3-green.log`). Mend taken out again (`except ValueError`): both fail again with
  `assert 1 == 2` (`S1-fix-6-F3-mended-out.log`); file restored byte for byte.

### F2 (c3ceb68)
- Change in `one_job.py`: a module lock `_THE_END`. `watch_life_line` takes it before `os._exit(70)`. New
  `send_last_frame(frames, body)`: serialises the frame, flushes `sys.stdout`/`sys.stderr` (stray library output goes
  to the logs first), takes the lock, writes and flushes the frame, then `os._exit(0)` while holding it (an
  `OSError` while writing, i.e. the reader is gone, gives `os._exit(70)`). `main` step 8 calls it for `done` or
  `failed`; the lock is never released, so whichever takes it first decides the code. About 30 lines. Docstring and
  README state the three sentences of the ruling.
- Tests first (a `close_input_when` option on the test `Helper` closes standard input the moment a whole frame
  matching a predicate has been read; `_check_the_end` asserts: exit 0 with exactly one whole last frame as the last
  line and nothing after it, or exit 70 with no whole last frame; any other exit code fails):
  - `test_input_closed_the_moment_done_arrives_after_a_slow_shutdown_exits_0` (a prelude registers an `atexit`
    sleep of 1 s, a library's slow clean-up, which makes the race certain);
  - `test_input_closed_the_moment_done_arrives_exits_0_every_time` (the reviewer's probe, 20 runs, fake model);
  - `test_input_closed_just_before_the_end_never_mixes_the_codes` [small frame] and [4 MB frame]: input closed at
    `accepted`, the job busy-waits 0 to 21 ms, 10 runs each.
  All bounds are `wait(60)`; no fixed sleep.
- First failure (`S1-fix-7-F2-red.log`): three tests failed with `AssertionError: exit 70 after a whole last frame:
  b'...{"event": "done", ...}\n'` (the slow-shutdown test, the 20-run probe, and the small-frame case). The 4 MB case
  passed before the mend (a 70 with a half frame is allowed).
- Green: 47 passed (`S1-fix-8-F2-green.log`). Mend taken out (life line without the lock, `send_last_frame` returning
  instead of `os._exit(0)`, i.e. the old behaviour): the same three fail again with the same message
  (`S1-fix-9-F2-mended-out.log`).

### Question C (10c8fcb)
- Change: `harden()` on Linux also calls `prctl(PR_SET_DUMPABLE, 0)` (constant `PR_SET_DUMPABLE = 4`) in its own
  `try/except Exception: pass`. 7 lines plus docstring and one README sentence.
- Test first: `test_harden_makes_the_process_not_dumpable` (Linux): in a child Python, `PR_GET_DUMPABLE` reads 1
  before `harden()` (so the test proves something) and 0 after. J1 still runs a whole job through `main` (it starts
  `python -m ao_worker.one_job`), and passes.
- First failure (`S1-fix-10-C-red.log`): `AssertionError: PR_GET_DUMPABLE after harden(): 1`. Green: 48 passed
  (`S1-fix-11-C-green.log`). Mend taken out (the prctl call replaced by `pass`): fails again with the same message
  (`S1-fix-12-C-mended-out.log`).

### F7 (9378a9f), with F4's text
- Change: `frame(frames, {"event": "accepted", "pid": os.getpid()})` (1 line). Smoke test: `OneJob.named_pid()`;
  check (a) requires `named == proc.pid`; (b) and (c) compare too (details carry `pidStarted`/`pidNamed`); check
  names say so. README and both docstrings say so.
- F4 text (same commit, it touches the README): the README and the module docstring now say that the helper itself
  writes no file of the job with `returnText`, and that onnxruntime (used by the voice filter) keeps a device id and a
  small database file in the user's cache folder and a session file in the temp folder, with no word, path or name.
  Nothing was turned off.
- Test first: J1 asserts `frames[0] == {"event": "accepted", "pid": h.p.pid}`; the fake-speech script test asserts
  the same with the script's pid (the script `exec`s, so the pid is the helper's).
- First failure (`S1-fix-13-F7-red.log`): `AssertionError: assert {'event': 'accepted'} == {'event': 'ac... 'pid':
  27250}` (J1) and the same in the script test. Green: 48 passed (`S1-fix-14`, `S1-fix-17`). Mend taken out: both
  fail again with the same message (`S1-fix-16-F7-mended-out.log`).
- The forking launchers (smoke runs below): the reviewer's `S1-rev-worker-forking` on Linux never reaches
  `accepted` (the helper exits 70 on the `getppid` check), so the comparison has nothing to compare; it fails (a)
  ("pidNamed: None", exit 70), (b) and (c), now at once (F5). To exercise the COMPARISON itself, I added
  `S1-fix-worker-forking-mac`: the same non-exec launcher, with `one_job`'s view of `sys.platform` set to "darwin"
  (no getppid check, no prctl), i.e. what a forking launcher on a Mac would look like. With it, every other part of
  (a) passes (exit 0, words found, events right) and only the pid differs: **(a), (b i), (b ii), (b iii) and (c) all
  FAIL on the pid alone** (e.g. (a) `pidStarted 2091, pidNamed 2094`; (c) `goneMs 21` but `pidStarted 2547,
  pidNamed 2548`). Before this commit the same stand-in would have passed every check.

## Smoke test: F5 and F6 (52c0719)

- **F5**: `OneJob` records the end of its output (`eof`); `wait_for(pred, timeout, gone=None)` returns False at once
  at that end or when `gone()` (polled four times a second) says the process that matters has ended. (a) passes
  `gone` = the helper's exit; (b) the same; (c) waits for the parent's `child` frame (gone = the parent's exit) and
  then for progress (gone = the parent's exit or the helper no longer alive). `kill_timed()` returns None when the
  process had already ended before the kill. The `one-job:` line prints a number only for what was measured on the
  helper itself: `killMax` only when all three kills were measured on a helper whose named pid matched (or, for (i),
  had not been named yet), `orphan` only when the pid matched; `n/a` otherwise. The reviewer's forking launcher now
  fails in **4 s** (was 851 s), line `kill to exit max n/a ms; ... child gone in n/a ms; ... load tiny n/a ms`.
- **F6**: three checks instead of one: (b i) 1 s after the start, "while starting: the model's load or the
  decoding"; (b ii) right after the first progress frame of the recognition; (b iii) in a new run 3 s after such a
  frame, "still recognising". (ii)/(iii) wait up to 120 s for that frame and fail with "the recognition did not begin
  within 120 s" when none comes, or "the helper ended by itself before its recognition began"; all three fail with
  "the helper ended by itself before the kill (the clip was too short)" (or "..., without a last frame, ...") when it
  ended first. Each kill's time to the exit is asserted (≤ 2 s); the largest goes into the line. (i) compares the pid
  when `accepted` has come (it can come later in a frozen program); (ii) and (iii) always compare.
- **Done differently: "a value above 0".** The helper's progress values are 0.02 (audio decoded, before the model's
  load) and 0.05 (model loaded, before `model.transcribe`), then 0.05 + 0.9 × (segment end / duration). The first
  frame "above 0" is therefore 0.02, which comes BEFORE the model's load, not when "the recognition has begun". I used
  the first progress value **above 0.05** (`ONE_JOB_RECOGNISING_ABOVE = 0.05`, commented), the first one that comes
  from a recognised segment, which is what the ruling's own words "(the recognition has begun)" and "(still
  recognising)" describe. With the literal reading, (ii) would kill during the model's load, which F6 set out to
  avoid. If the coordinator wants the literal 0, it is one constant.
- Shown to fail: `short` (clip 3.4 s): (b iii) FAILS "the helper ended by itself before the kill (the clip was too
  short)", line `kill to exit max n/a ms`; `norecog` (the 120 s wait set to 1 s): (b ii) and (b iii) FAIL "the
  recognition did not begin within 1 s" (`S1-fix-21-smoke-F6-variants.log`). In the `short` run (b ii) still PASSED:
  the kill came at progress 0.876, before that 3.4 s clip ended, so the helper was still recognising; only (iii)
  needs the long clip.

### The `one-job:` line as printed here (final code, `S1-fix-20-smoke-F5F6-final.log`, variant normal)
```
one-job: kill to exit max 64 ms; parent killed, child gone in 8 ms; worker still answering; load tiny 438 ms
```
Details of that run: (a) pid 1075 named 1075, words curiosity/beside/moment; (b i) 20 ms at phase `accepted`;
(b ii) 64 ms at progress 0.065; (b iii) 64 ms at progress 0.0952; (c) gone in 8 ms; worker answering 4/4.
The shape the workflows grep (`one-job: kill to exit[^"]*`) is unchanged.

## Runs

| Run | Result |
|---|---|
| `S1-fix-1` one-job file with F1/F8 tests | 1 failed (my first R35 test: Python refuses a folder as stdin), 40 passed, 6.3 s |
| `S1-fix-2` the same after the fix of that test | 41 passed, 6.1 s |
| `S1-fix-3-mut-*` R11, R35, R35b, R36, R07 | all five caught by assertion (each 0.2–0.8 s) |
| `S1-fix-4` F3 red | 2 failed, 41 passed, 6.8 s |
| `S1-fix-5` F3 green | 43 passed, 6.5 s |
| `S1-fix-6` F3 taken out | 2 failed (selected), 0.3 s |
| `S1-fix-7` F2 red | 3 failed, 44 passed, 11.6 s |
| `S1-fix-8` F2 green | 47 passed, 12.7 s |
| `S1-fix-9` F2 taken out | 3 failed, 2 passed (selected), 2.4 s |
| `S1-fix-10` C red | 1 failed, 47 passed, 14.4 s |
| `S1-fix-11` C green | 48 passed, 13.5 s |
| `S1-fix-12` C taken out | 1 failed, 1 passed (selected), 0.5 s |
| `S1-fix-13` F7 red | 2 failed, 46 passed, 12.2 s |
| `S1-fix-14` F7 green | 48 passed, 12.1 s |
| `S1-fix-15` smoke one-job, F7 comparison (normal, forking-mac) | normal PASSED in 16 s; forking-mac FAILED (a), (b), (c) on the pid, 30 s |
| `S1-fix-16` F7 taken out | 2 failed (selected), 0.5 s |
| `S1-fix-17` one-job file | 48 passed, 12.0 s |
| `S1-fix-18` smoke, F5/F6 first version, normal | PASSED in 46 s |
| `S1-fix-19` smoke forking, forking-mac, short (first version) | FAILED in 3 s / 66 s / 14 s, as intended; led to two refinements (messages; no number from a launcher) |
| `S1-fix-20` smoke final: normal, forking, forking-mac | PASSED in 43 s / FAILED in 4 s / FAILED in 56 s |
| `S1-fix-21` smoke final: short, norecog | FAILED in 10 s / 8 s, as intended |
| `S1-fix-22` worker's whole suite | **486 passed, 6 skipped, 144 s** (the skips existed before: clip/DNG not downloaded in this worktree; root-permission tests) |
| `S1-fix-23` `node --test scripts/build-sidecars.test.mjs` | 11 passed, 0.15 s |
| `S1-fix-24` one-job file at the final head | **48 passed, 14.2 s** |
| `ruff --select F,E9` on the three changed Python files | clean |

No test failed by a time-out; nothing needed a second run. Every smoke run read the model from `probes/hf/hub`
(`AO_MODELS_DIR`, and `HF_HOME` set to `probes/hf` in the driver), with no download; a listing of `probes/hf` (paths,
sizes, mtimes) was identical before and after each driver run ("probes/hf unchanged: True" in every smoke log).
Every smoke run stayed well under ten minutes (longest 66 s).

## Outside the bounds / things found

- Nothing changed outside `one_job.py`, `smoke_test.py`, `README.md` and `tests/test_one_job.py`.
- A process `node .../worktrees/rehearsal/apps/cli/tests/stub-transcribe-worker.mjs --one-job` (pid 26402) appeared
  in my leftover listing during the first smoke runs. It belongs to another agent's worktree (`rehearsal`), not to
  me; I did not touch it, and it was gone by the final runs. No process of mine is left.
- Commit 52c0719 also rewraps two over-long lines that earlier commits of mine had made (one in `one_job.py`'s
  docstring, one in `tests/test_one_job.py`); its message says so.

## What I am unsure of

1. **F6's threshold** (above 0.05 instead of above 0), explained above.
2. **F2, a stuck writer**: the main thread holds the lock while it writes the last frame. If the engine stopped
   READING stdout and closed stdin while a large last frame does not fit the pipe, the write blocks with the lock held
   and the life line can no longer end the process; it would live until the engine kills it or reads. If the engine
   is gone, its read end closes too and the write fails (EPIPE -> exit 70), so only a live engine that stops reading
   can cause this. Stage 2's engine kills with SIGKILL anyway. The ruling's lock design implies this; I note it.
3. **F2, `os._exit(0)`** skips `atexit` handlers and the interpreter's shutdown after the last frame (that is the
   point); stray output is flushed to the logs just before. Nothing in the helper needs a clean shutdown.
4. **The forking-mac stand-in** is an emulation (it swaps `one_job`'s `sys` for a proxy whose `platform` is
   "darwin"); it is not a real Mac build. The real proof comes from the next Mac CI run.
5. **(b i) and the pid**: in a frozen program, 1 s may come before `accepted`; then (b i) has nothing to compare and
   passes on the time alone; (b ii) and (b iii) always compare.
6. **R36's test** is caught by its exit-code assertion (70 vs 2), not by the "no accepted" assertion, because under the
   mutation the helper sees its input closed by `communicate` before it sends `accepted`.

## Final state

`git -C /home/user/AlexandrineOxiana/.claude/worktrees/fr-825 status --short`: empty.

```
52c0719 media worker smoke test: one-job checks end at once, and kill at three named moments
9378a9f media worker: the one-job helper names its own pid; the smoke test compares it
10c8fcb media worker: the one-job helper is not dumpable on Linux
c3ceb68 media worker: the one-job helper's exit code agrees with its last frame
c331e8d media worker: a request line that cannot be parsed for any reason is refused
e2a29e4 media worker tests: hardening before the request, read errors, the fixture's one argument
b448e4e media worker: `ao-worker --one-job`, its smoke checks and the fake-speech script
26d2d60 media worker: one transcription in a process of its own (ao_worker.one_job)
5fd4c82 media worker: move the body of a job's run into jobs.execute
```

Scratch files I made and keep as evidence (all named `S1-fix-*` in `<scratch>`): `S1-fix-mutate.py`,
`S1-fix-smoke.py`, `S1-fix-worker-forking-mac`, and the logs `S1-fix-1` to `S1-fix-24`. I removed none and changed
none of the reviewer's `S1-rev-` files or `probes`.
