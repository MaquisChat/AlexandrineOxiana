# Review: round 29, stage S1 (`ao-worker --one-job`), adversarial

Reviewer's report. Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-825`, branch `r29-s1-one-job`, 183c299..b448e4e.
At the start HEAD was b448e4e and `status --short` was empty. At the end they were the same: HEAD b448e4e, status empty.
I made no probe file in the worktree. Every mutated file was put back with `git checkout --` right after its run.
My scripts and logs are in `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29/`
(called `<scratch>` below): `S1-rev-probes.py`, `S1-rev-smoke.py`, `S1-rev-worker`, `S1-rev-worker-forking`,
`S1-rev-mutate.py`, `S1-rev-<n>-*.log`, `S1-rev-mut-R<nn>.log`. I removed my copy of the `tiny` model (`S1-rev-models`).

## Verdict: READY WITH FIXES

I found no Critical fault. In every probe, no word of a transcript, no path and no file name reached a log or a frame
other than `done`. The life line ended the helper within 4 to 32 ms at every moment I tried. Core files are off before
the request is read. No child process was started. Stray output from Python and from C did not break the frames.

One Important gap needs only a test: no test checks that `harden()` runs before the request is read.

Three Minor product points remain: a `done` frame can be followed by exit 70; a deeply nested request ends with exit 1
and no `refused` frame; the README says "writes nothing" while onnxruntime writes files. None of them breaks a design
point or a ruling for this stage. The coordinator can decide whether they wait for stage 2 (question A).

## 1. Built as the design (D.4) and the brief's rulings say?

| Point | Status |
|---|---|
| D.4.1 `jobs.execute`, a pure move, in its own commit with J9 | Done. The text in `execute` is the old `try/except` body, line for line. `_run` passes `lambda j, c: self.handlers[j.type](j, c)`, so the handler lookup is still inside the `try`. For done, done after a cancel (media and tool), JobCancelled, JobError (with and without a cancel), any other exception (with and without a cancel), `_run` ends with the same status, result and error as before. One extreme case differs: a BaseException raised by `log.info` after `status = "done"` used to leave "done" and now leaves "failed". It is not reachable in practice. |
| D.4.2 step 1 `harden()`: RLIMIT_CORE (0,0) and Linux PDEATHSIG, failure ignored | Done. Probe: `/proc/<pid>/limits` shows core 0/0 while the helper is still waiting for its request (`S1-rev-8-children.log`). |
| step 2 descriptors (frames on a dup of 1, ASCII, line-buffered; `dup2(2,1)`; life = dup(0); `/dev/null` on 0) | Done (`S1-rev-8`: 0=/dev/null, 1 and 2 = the stderr pipe, 3 = frames, 4 = life). |
| step 3 refuse `AO_WORKER_TOKEN` | Done, and stricter: any letter case, and an empty value is also refused (`S1-rev-7`). |
| step 4 one line ≤ 1 MiB; empty read → 70; JSON; type; `validate_job`; Linux `getppid` → 70; refusal = one `refused` frame, exit 2 | Done, with two differences the builder named: `parent` is required on every system, and an input that ends partway through the line exits 70. |
| step 5 life-line daemon thread, `os._exit(70)` | Done. |
| step 6 logging to stderr at `AO_WORKER_LOG_LEVEL`; `accepted` | Done. An unknown level falls back to INFO. |
| step 7 `Job` + `OneJobContext` (progress per whole percent; `popen`/`workdir` raise `JobError INTERNAL`) | Done. |
| step 8 `execute(job, transcribe.run, ctx, True)`; one `done`/`failed`; `ensure_ascii`; return 0 | Done. |
| `EXIT_PARENT_GONE = 70`; logs give counts only | Done. Checked at DEBUG with the real model (`S1-rev-3-leaks.log`). |
| D.4.3 entry `args == ["--one-job"]`; usage line; spec hidden import | Done. |
| D.4.4 fixture script, README | Done. The fixture's branch also requires exactly one argument (a difference the builder named). |
| Smoke (a) accepted, progress, one done; exit 0 | Done. Shown to fail when the helper never runs (`S1-rev-11`, forking variant). |
| Smoke (b) clip ≥ 10 min made at test time; SIGKILL at 1, 3, 6 s; end ≤ 2 s each (ruled) | Done. Shown to fail with a bound of 0 (`bound0`) and with a clip too short (`short`: the 3 s and 6 s kills come after the end, so it fails). The 1 s kill falls during decoding, not recognition (F6). |
| Smoke (c) parent SIGKILLed → child gone ≤ 3 s | Done. Shown to fail with a bound of 0 (`orphan0`). The builder showed it fails with the life line and PDEATHSIG removed. |
| Smoke (d) (ruled) both copies at once; worker still answers `/health` | Done. Shown to fail with the worker killed (`deadworker`, `S1-rev-10`). |
| Ruling: the smoke run fails (non-zero, plain message) on each of the four conditions | Done. Each failing check prints `FAIL <name> — <detail>`, and `main()` returns 1 when any check failed. |
| Ruling: ONE line `one-job: kill to exit max N ms; parent killed, child gone in N ms; worker still answering; load tiny N ms` | Done, in exactly that shape. When a number is missing it prints `n/a`, and when nothing was killed it can print a misleading `max 0 ms` (F5). |
| Ruling: Mac and Linux summaries get the line; a missing line does not fail the step | Done differently: both read the line from the smoke REPORT (`*.smoke.json`), not from the console. `\|\| true` covers a missing line. The workflows change nothing else (only those lines and a comment). |
| Ruling: no file > 100 KB added | Done (the long clip is written in the temporary folder). |
| Files outside the brief's list | None changed. |
| No new sentence on a screen | None. The new texts are developer text: the usage line, refusal messages on the pipe, the README. |

## 2. Findings

### F1 — Important — no test checks that `harden()` runs before the request is read
- **What is wrong:** D.4.2 step 1 and the brief (question 6) require hardening before anything reads the request. The code
  does this; my probe saw core 0/0 while the helper waited for its request. But mutation R11 moves `harden()` to after
  the request and the parent check, and all 37 tests still pass. J7 looks at the limits only inside the job, which
  runs after both places.
- **Evidence:** `<scratch>/S1-rev-mut-R11.log` (37 passed). Probe: `<scratch>/S1-rev-8-children.log`, first line.
- **Fix:** a test that starts the helper with core files allowed, does NOT send the request, and reads the core limit
  (and on Linux the PDEATHSIG) of the waiting process. On Linux that is `/proc/<pid>/limits`. On other systems a
  prelude can record `getrlimit` inside the patched `read_request`. **Tests only.**

### F2 — Minor — a whole `done` frame can be followed by exit code 70
- **What is wrong:** after the `done` frame is flushed, `main` returns and the interpreter shuts down. During that time
  the life-line thread still runs. If the engine closes standard input as soon as it has read `done`, the thread calls
  `os._exit(70)`. The reader then sees one complete `done` line and exit code 70. Under D.1 step 10 ("exactly one done …
  exit code 0") stage 2 would treat that as `FAILED`, even though a good result arrived. Nothing in stage 1 closes
  standard input early, so this only matters if stage 2's engine does.
- **Evidence:** `<scratch>/S1-rev-5-doneclose.log`: with the fake model and standard input closed at the moment `done`
  arrived, 40 runs gave exit 0 39 times and exit 70 once. With the real `tiny` model, 12 of 12 gave 0 (`S1-rev-4-lifeline.log`).
- **Fix (one of):** have the life-line thread exit 0 once the last frame has been written (a flag set under a lock
  after the flush), or call `os._exit(0)` right after the last flush. Or have stage 2 never close standard input
  before the exit and say so in the protocol. Needs a test either way. **Product code, or a stage 2 rule (question A).**

### F3 — Minor — a deeply nested request ends with exit 1 and no `refused` frame
- **What is wrong:** `json.loads` raises `RecursionError` (not `ValueError`) for a line of nested brackets under 1 MiB.
  It escapes `parse_request`, Python prints a traceback on standard error, and the exit code is 1 with no frame. The
  protocol promises "a request it will not run gets one `refused` … exit 2". Nothing leaked: the traceback holds no
  value from the request.
- **Evidence:** `<scratch>/S1-rev-3-leaks.log`, lines "malformed deep nesting" and "deep nesting in params".
- **Fix:** catch `RecursionError` with `ValueError` in `parse_request` (or catch any `Exception` while parsing), plus a
  test. **Product code.**

### F4 — Minor — "with `returnText` it writes nothing" is not quite true: onnxruntime writes files
- **What is wrong:** each helper run (VAD through onnxruntime) creates `$XDG_CACHE_HOME/Microsoft/DeveloperTools/.onnxruntime/deviceid`
  and `onnxruntime.db` (an SQLite file kept open during the job), and `$TMPDIR/.ses`. They hold a device id and
  timestamps, and no word, path or name (checked byte by byte). The long-lived worker does the same today. J1 checks
  only the job's folder, and the README and the module's docstring say nothing is written.
- **Evidence:** `<scratch>/S1-rev-3-leaks.log` (file list and contents), `S1-rev-8-children.log` (the open descriptors).
- **Fix:** reword the README and the docstring ("the helper writes no file of the job; onnxruntime keeps a device id
  in the cache folder"). Stage 2 already points `TMPDIR` at the job's folder (D.1). Optionally disable onnxruntime's
  telemetry. **Text only, or product code if telemetry is to be turned off.**

### F5 — Minor — the smoke test waits 600 s (and then 120 s) when a helper dies without a last frame
- **What is wrong:** `OneJob.wait_for` waits on frames only. If the helper exits early (exit 70, a crash), check (a)
  waits the full 600 s and check (c) waits 120 s before failing. The run does fail; it only fails late. The `one-job:`
  line then reads `kill to exit max 0 ms`, because the three helpers had already ended before the kills.
- **Evidence:** `<scratch>/S1-rev-11-smoke.log`, variant `forking` (a launcher that does not exec, which makes the
  helper exit 70 on Linux): FAILED after 851 s. This run went past my tool's 10-minute limit and the tool moved it to
  the background by itself. I waited for it to end and started nothing else meanwhile. No process was left behind.
- **Fix:** end the waits when the process has exited (`proc.poll() is not None` in the predicate, or a notify from the
  reader thread at end of output). Print `n/a` instead of a time when the process had already ended before the kill.
  **Developer code only (smoke_test.py).**

### F6 — Minor — smoke (b) says "while recognising" but asserts only "not yet ended"; the 1 s kill lands during decoding
- **What is wrong:** at 1 s the 10-minute clip is still being decoded (phase `accepted` in every run of mine and of the
  builder's). The ruling wants "the recognition still running at the kills". The check records the phase but does not
  require it. On a slower Mac, all three kills could land before recognition and the check would still pass.
- **Evidence:** `<scratch>/S1-rev-10-smoke.log`, `phaseAtKill: ['accepted', '0.05', '0.05']`.
- **Fix:** require, for at least the 3 s and 6 s kills, a `progress` ≥ 0.05 before the kill (wait for it if needed, then
  kill at the stated offset), or rename the check. **Developer code only.**

### F7 — Minor — a launcher that forks would pass every smoke check on a Mac
- **What is wrong:** (b) and (c) time the process the smoke test started. If the frozen program ever ran Python in a
  child process, the SIGKILL would end only the launcher. On Linux the `getppid` check exposes this (my forking
  stand-in fails (a), (b) and (c)). On a Mac there is no such check, so all four checks would pass while the real
  helper lived on until its life line closed. The builder named this doubt. PyInstaller's one-folder mode is not
  known to fork, so this is a missing proof, not a known fault.
- **Evidence:** `<scratch>/S1-rev-11-smoke.log` (forking variant on Linux), `<scratch>/S1-rev-worker-forking`.
- **Fix:** put the helper's own `os.getpid()` in the `accepted` frame and have the smoke test (and later the engine)
  compare it with the pid it started, on every system. **Product code (one field) and the smoke test.**

### F8 — Minor — test gaps for smaller guards
- R31: `_run` with the handler looked up outside `execute` (`execute(job, self.handlers[job.type], ...)`) is NOT caught.
  J9 has no case for a type without a handler, which is exactly what the lambda keeps. Not reachable through the app
  today, because every type in `JOB_TYPES` has a handler.
- R35: a read error on the life line raised instead of read as an end: NOT caught.
- R36: the fixture script without `[ "$#" -eq 1 ]`: NOT caught.
- J10 catches the missing `dup2(2, 1)` with a `JSONDecodeError` inside the test's `frames()`, not with an assertion
  (`S1-rev-mut-R07.log`). An explicit `assert all(line.startswith(b"{") ...)` would make it an assertion.
- J5 compares the exit time with a fixed 1.0 s on a shared machine (it passed every time here, 4 to 32 ms in the probes).
  J6 sleeps a fixed 0.3 s before checking that nothing was created; that sleep is harmless but proves nothing.
- **Fix:** add the three cases and the assertion. **Tests only.**

Points I attacked that held (no finding):
- **Leaks.** Success, INPUT_NOT_FOUND, UNSUPPORTED_INPUT, TOOL_NOT_INSTALLED, MODEL_UNAVAILABLE, nine kinds of
  refusal, seven kinds of malformed line, all at DEBUG with the real model: no transcript word, path, folder or file
  name in standard error or in any frame but `done` (`S1-rev-3`).
- **Life line.** Exit 70 within 4 to 114 ms at every moment I tried: before the request, during its read, right after
  `accepted`, during the load, during recognition at +0, 0.5, 2 and 5 s (`S1-rev-4`). A cut 8 MB `done` frame leaves
  a partial last line with no newline and nothing after it (`S1-rev-5`).
- **Frames.** U+2028, U+2029, NUL, lone surrogates, ESC, U+0085, BOM, an emoji and 6 MB of text gave two ASCII lines
  that round-trip exactly (`S1-rev-6`). In the real handler a lone surrogate fails the job on `encode("utf-8")`, so it
  never reaches a frame. Never two terminal frames.
- **The request.** Two requests on one line → refused. Two lines → the second is ignored. Extra keys → run. CRLF and a
  BOM → run. A UTF-16 line is decoded and run (json's own detection; harmless). A float or bool parent → refused. The
  helper's own pid, or its grandparent's, as parent → 70 (`S1-rev-7`). A huge integer → refused.
- **Children and core files.** No child process during a real run. A SIGSEGV with core files allowed at the start
  leaves no core file, while the control without the helper does leave one (`S1-rev-8`).
- **Stray output.** `print`, `sys.stdout.write` with no newline, `os.write(1)`, C `printf`, and `sys.__stdout__`
  during recognition: every stdout line is a frame; the stray text is in standard error (`S1-rev-9`).
- **Entry.** Only the exact single argument `--one-job` is accepted. The worker's start, its token handling, the `-m`
  modes and `__main__.py` are unchanged.
- **NaN or Infinity in a result** would be written as non-strict JSON. The worker's HTTP path has the same behaviour
  (`app.py:166`) and the real handler gives finite numbers. Not counted as a finding.

## 3. Mutations (42, each alone; `<scratch>/S1-rev-mutate.py`; logs `S1-rev-mut-R<nn>.log`)

| # | Design H | Mutation | Result |
|---|---|---|---|
| R01 | M19 | life-line thread not started | caught: J5 (its wait fails "did not end within 10 s", an AssertionError raised by the wait) |
| R02 | M20 | `str(e)` in the failed message | caught: J4, J9 (assertion) |
| R03 | M20 | `e` in the log | caught: J4 (assertion) |
| R04 | M21 | `OneJobContext.popen` inherited | caught: J6 ("DID NOT RAISE") |
| R05 | M22 | no `setrlimit` | caught: J7 (assertion) |
| R06 | M23 | entry accepts `args[0] == "--one-job"` | caught: J13 (assertion) |
| R07 | M27 | `dup2(2, 1)` removed | caught: J10, but by a JSONDecodeError in the test, not an assertion (F8) |
| R08 | M28 | empty request read as a refusal | caught: J11 and the cut-line test (assertion) |
| R09 | – | no PR_SET_PDEATHSIG | caught: J7 (assertion) |
| R10 | – | `harden()` never called | caught: J7 (assertion) |
| R11 | – | `harden()` moved after the request is read | **NOT caught** (F1) |
| R12 | – | descriptor 0 not /dev/null | caught: J7 (assertion) |
| R13 | – | no token check | caught: J12 (assertion) |
| R14 | – | token check by value | caught: J12 (assertion) |
| R15 | – | line bound one byte short | caught: exact-bound test (assertion) |
| R16 | – | no bound without an end of line | caught: J8 case 2 (by the wait: "did not end within 30 s") |
| R17 | – | no job-type check | caught: J2 (assertion) |
| R18 | – | no `validate_job` | caught: J3 (assertion) |
| R19 | – | parent's type not checked | caught: parent tests ×4 (assertion) |
| R20 | – | no `getppid` check | caught: parent-gone test (assertion) |
| R21 | – | `ensure_ascii=False` | caught: ASCII test (exit 1 asserted; the ASCII file encoding is a second guard) |
| R22 | – | progress on every call | caught: progress test (assertion) |
| R23 | – | no `accepted` | caught: J1, J4, ASCII test, fixture test (assertion) |
| R24 | – | cancelled end gives `error: null` | caught: cancelled test (assertion) |
| R25 | – | life line exits 0 | caught: J5 (assertion) |
| R26 | – | life-line thread not a daemon | caught: J1 (by the wait: "did not end within 60 s"; run with `-k answers_accepted` only, because every test would wait 60 s) |
| R27 | – | `workdir` inherited | caught: J6 |
| R28 | – | `done` twice | caught: J1, ASCII test (assertion) |
| R29 | – | `execute` ignores a cancel after return | caught: J9 (assertion) |
| R30 | – | `execute`: JobError after a cancel is failed | caught: J9 (assertion) |
| R31 | – | `_run` looks the handler up outside `execute`'s `try` | **NOT caught** (F8) |
| R32 | – | JobCancelled mapped to failed | caught: J9 (assertion) |
| R33 | – | `cancel_after_return=False` in one_job | not caught; equivalent (nothing sets the cancel in a helper) |
| R34 | – | empty request ends with exit 0 | caught: J11, cut-line test (assertion) |
| R35 | – | a read error on the life line raised | **NOT caught** (F8) |
| R36 | – | fixture script without `$# -eq 1` | **NOT caught** (F8) |
| R37 | – | fixture script's branch runs nothing | caught: fixture test (assertion) |
| R38 | – | usage line without the mode | caught: J13 (assertion) |
| R39 | – | life line read on descriptor 0 itself | caught: 23 tests (assertion) |
| R40 | – | frames block-buffered | not caught; equivalent (`frame()` flushes) |
| R41 | – | `frame()` without flush | not caught; equivalent (line buffering) |
| R42 | – | the line end kept in the request | not caught; equivalent (`json.loads` ignores it) |

Every mutation of section H that touches the worker (M19 to M23, M27, M28) was caught. M19 is caught by J5's time-out
wait, which raises an AssertionError, as the design intends. M1 to M18 and M24 to M26 belong to the engine (stage 2).

## 4. The tests J1 to J13

| Test | Asserts what its name says? | Can it pass for the wrong reason / timing |
|---|---|---|
| J1 | Yes: first `accepted`, one `done` last, rising progress, the two text keys, the text not in stderr, nothing in the job folder | It checks only the job folder (F4). Fake model only. |
| J2 | Yes | – |
| J3 | Yes (the exact BadRequest text) | – |
| J4 | Yes, at DEBUG | – |
| J5 | Yes | A fixed 1.0 s bound on a busy machine. Waits up to 30 s for the fake's hold marker. |
| J6 | Yes (`popen` refused on its own, with `workdir` patched) | A fixed 0.3 s sleep that proves nothing. |
| J7 | Yes, and stronger than the design (core files allowed at the start; PDEATHSIG; descriptor 0) | Reads the limits inside the job, so it misses the order (F1). On a machine with a hard core limit of 0, R05 could not show. |
| J8 | Yes (three cases plus the exact bound) | – |
| J9 | Yes for 8 ends | No case for a missing handler (R31). |
| J10 | Yes | Catches R07 by a parse crash, not an assertion. Stray output only during the load (my probe covered recognition). |
| J11 | Yes | – |
| J12 | Yes (two letter cases) | The empty value is not tested on its own, although R14 shows the check holds. |
| J13 | Yes (eight near-misses) | – |

First failures: the builder's red logs (`S1-1`, `S1-4`, `S1-13`, `S1-15`) match the report. J9 failed with
`AttributeError: ... no attribute 'execute'`. The one-job tests (25) failed because the module was missing (exit 1),
which is not the specific reason each test is for. My mutations above give the stronger, per-guard proof, as the
builder also says.

## 5. What I could not check
- The frozen program, on any system (there is no packaged build here). I ran everything from source through
  `packaging/entry.py` with my own stand-in.
- macOS: the life line without PDEATHSIG, whether PyInstaller forks there (F7), and the Mac CI summary line. The
  workflows' `grep` lines I read only as code; I did not run them.
- The whole worker suite: the brief asks for single test files. I ran `tests/test_one_job.py` and
  `tests/test_packaging_entry.py` at baseline (44 passed). That one baseline command named both files; every
  mutation run named one file.
- Apport or systemd-coredump on a user's Linux: here `core_pattern` is `core`. `PR_SET_DUMPABLE 0` would be a stronger
  guard than RLIMIT_CORE against a crash handler that pipes cores (question C).
- The `/proc/<pid>/mem` line in `S1-rev-8` means nothing: I ran as root.

## 6. Questions for the coordinator
A. F2 (`done` then exit 70): (a) fix it in the helper now (the life-line thread exits 0 once the last frame is
   flushed), with a test; (b) leave the helper and make stage 2's engine never close standard input before the exit,
   written into the protocol; (c) have stage 2 accept a whole `done` with exit 70. **I recommend (a):** it is small,
   and it makes the helper's exit code mean one thing.
B. F7 (forking launcher on a Mac): (a) add the helper's pid to the `accepted` frame now and compare it in the smoke
   test on every system; (b) leave it for stage 2's engine; (c) accept the risk. **I recommend (a):** it turns the
   builder's doubt into a check on the next Mac build.
C. Core files: (a) add `prctl(PR_SET_DUMPABLE, 0)` on Linux to `harden()` (it also stops other processes of the same
   user from reading the helper's memory through ptrace), with a test; (b) keep RLIMIT_CORE only, as designed.
   **I recommend (a)**, as a ruling, because the design did not ask for it.
D. F5 and F6 are in the smoke test, which is developer code: (a) the fixer fixes them in this round; (b) later.
   **I recommend (a)** for F6 (it is the ruling's intent); F5 can wait.
