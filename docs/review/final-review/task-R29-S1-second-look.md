# Second look: round 29, stage S1 (`ao-worker --one-job`), after the fix round

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-825`, branch `r29-s1-one-job`, b448e4e..52c0719 (six
commits). At the start HEAD was 52c0719 and `status --short` was empty. At the end they are the same. I made no file
in the worktree; every mutated file was put back with `git checkout --` right after its run (status checked after each).
My scripts and logs are in `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29/`
(called `<scratch>` below), all named `S1-look-*`: `S1-look-probes.py`, `S1-look-dumpable.py`, `S1-look-smoke.py`,
`S1-look-mutate.py`, and the logs `S1-look-1` to `S1-look-9`, `S1-look-probe-*.log`, `S1-look-m<id>.log`.
Every command that started the worker's Python carried `ORT_DISABLE_TELEMETRY=1` (see "Children without the variable").

## Verdict: NOT READY

One product fault remains, opened by the F2 mend (N1, Important): on a Mac, a helper that is writing a large last
frame which nobody reads can no longer be ended by its life line, and lives on after its parent's death when another
process holds the read end of its standard output. On Linux PR_SET_PDEATHSIG covers this. Everything else that is
still wrong is tests, smoke-test code or text. If the coordinator rules N1 accepted (question A, option b or c), the
verdict becomes READY WITH FIXES.

Nothing of a transcript, no path and no file name reached a log or a frame other than `done` in any probe (all at DEBUG).
No helper exit code disagreed with its last frame in any of my runs (300 small-frame runs, 24 runs with an 8 MB frame).

## 1. The ruled points

| Point | Status | Evidence |
|---|---|---|
| F1 hardening before the request is read (tests only) | **Done.** R11 is caught by assertion. | `S1-look-mR11.log` |
| F2 exit code agrees with the last frame (product, own commit c3ceb68) | **Done as ruled** (the lock). Holds in every probe below. But it opens N1, and its text says one thing that is not true (N4). | `S1-look-3`, `S1-look-4` |
| F3 any parse error refused (product, own commit c331e8d) | **Done.** 45 kinds of bad line: each gives one `refused` and exit 2, or exit 70 for a parent that is a valid but wrong number; never a traceback, never a word of the request. | `S1-look-2-probe-f7-f3.out` |
| F4 text only | **Done.** README and docstring say what is true; nothing was turned off. | diff |
| F5 a helper that ends early fails at once; no unmeasured number | **Done.** The forking launcher fails in 3 to 4 s (was 851 s); the line prints `n/a`. | `S1-look-8`, `S1-look-mS4a/b` |
| F6 three named kills | **Done differently, and the reason holds**: the first progress value above 0.05 is the first that can come from a recognised segment (see §3.5). The phase is recorded but not asserted (N5). | `S1-look-7` |
| F7 pid in `accepted`, compared in (a), (b), (c) (product, own commit 9378a9f) | **Done.** The pid is the helper's own in all four ways of starting it. (a), (b ii), (b iii) and (c) always compare; (b i) compares only when `accepted` has come (N6). | `S1-look-2`, `S1-look-8` |
| F8 R35, R36, J10 assertion, J5 5 s (tests only) | **Done.** R35 and R36 are caught by assertion; J10 asserts with a plain message; J5's bound is 5 s. | `S1-look-mR35.log`, `S1-look-mR36.log` |
| Question C PR_SET_DUMPABLE 0 (product, own commit 10c8fcb) | **Done.** Proven as a non-root user (§3.4). | `S1-look-6-dumpable.log` |

Nothing else changed: 52c0719 also rewraps one docstring line of `one_job.py` and one line of a test prelude (read:
text only). Every product mend is in a commit of its own with its tests. All changes are inside the bounds (`one_job.py`,
`smoke_test.py`, `README.md`, `tests/test_one_job.py`). The new refusals use fixed messages; the logs hold ids, counts
and exception type names only. Baseline: `tests/test_one_job.py` 48 passed in 12.8 s (`S1-look-1`),
`tests/test_packaging_entry.py` 7 passed (`S1-look-9`). No run failed by a time-out.

## 2. Findings

### N1 — Important — on a Mac, the F2 lock can keep a helper alive after its parent has died
- **What is wrong:** the main thread takes `_THE_END` and then blocks in `frames.write` while a last frame larger than
  the pipe is not read. The life-line thread then waits for the lock for ever, so the end of standard input no longer
  ends the process. Before the fix, the life line always ended it at once. On Linux the parent's death still kills the
  helper (PR_SET_PDEATHSIG); on a Mac only the closing of the read end of standard output can end it (EPIPE, exit 70).
  If any process other than the parent holds that read end, the helper outlives its parent for as long as that process
  lives. By the letter of the severity rule this is "a helper can outlive its parent"; I rate it Important because it
  needs a process that holds the read end of standard output but not the write end of standard input (an ordinary fd
  leak through a fork would leak both, and then the old life line would not have fired either).
- **Evidence** (`S1-look-4-probe-stuck.out`, the fake model's job replaced by an 8 MB `done`):
  - The reader stops in the middle of the last frame and closes standard input: the helper is still alive 5 s later.
    Then closing the read end gives exit 70 in 4 ms (no traceback); SIGKILL gives -9 in 3 ms.
  - The parent is SIGKILLed while the helper is stuck: Linux, no leak: gone at once; Linux, read end held by a sibling
    (`sleep 12`): gone at once (PDEATHSIG); Mac-like (the fixer's emulation: `one_job.sys.platform` = "darwin", so no
    PDEATHSIG and no getppid check), no leak: gone in 10 ms; **Mac-like, read end held by the sibling: gone only after
    11.0 s, when the sibling ended**; the same with the life line of b448e4e (no lock): gone at once.
  - The emulation is not a real Mac (the fixer's doubt (ii) applies here too).
- **What a fix would have to do:** let the life line end the process even when the last frame is stuck, for example
  `_THE_END.acquire(timeout=<a few seconds>)` and then `os._exit(70)` in any case (a frame that has not been written
  whole by then gives 70 with a half frame, which the ruling allows), with a test that closes standard input while a
  large last frame is not read and expects exit 70 within the bound. Or a rule for stage 2 that the engine reads standard
  output to its end (or kills) and never hands that pipe to another process. **Product code (or a stage-2 rule).**

### N2 — Important — three guards added by the F2 mend have no test
- **What is wrong:** in `send_last_frame`:
  - `except OSError: os._exit(70)` (the reader is gone): removed (L11), all 48 tests pass. Without it, a reader that
    has gone away gives a traceback and exit 1 instead of 70. No test closes standard output.
  - the flush of `sys.stdout`/`sys.stderr` before the last frame (L12): removed, all pass. The test helper sets
    `PYTHONUNBUFFERED=1`, so a test could not see it in any case; in the packaged program stray output that was still
    buffered would be lost from the logs at `os._exit`.
  - `os._exit(0)` while the lock is still held (L5: the lock released first): all pass. The window is tiny.
  - Also, L3 (the lock taken only after the write and flush) was caught by only one of the four F2 tests (the 20-run
    probe), that is by a race that happened to show.
- **Evidence:** `S1-look-mL11.log`, `S1-look-mL12.log`, `S1-look-mL5.log` (48 passed each), `S1-look-mL3.log`.
- **What a fix would have to do:** a test that closes the read end of standard output before the last frame (my probe
  `outclosed` does it: exit 70, no traceback); a test without `PYTHONUNBUFFERED` that prints without a flush during
  the job and finds the text in standard error; for L3 and L5 a deterministic test (for example a prelude that delays
  the life-line thread's wake-up or wraps `frames.write`). **Tests only.**

### N3 — Minor — standard output closed before `accepted` or before a refusal: traceback and exit 1
- **What is wrong:** `frame()` raises BrokenPipeError in `main` for the `accepted` or `refused` frame; Python prints a
  traceback (source lines only, no value of the request) and exits 1, not 70 or 2. The process does end. Not changed by
  the fix (b448e4e behaves the same). Also: a result that json cannot write (not reachable with the real handler) gives
  exit 1 with a traceback and no last frame; SIGINT while the last frame is written gives -2 with a half frame, SIGTERM
  -15: never a whole frame with a code other than 0, and never a hang with the lock held.
- **Evidence:** `S1-look-5-probe-outclosed.out`, `S1-look-4-probe-stuck.out` (lastexc).
- **Fix:** catch OSError around those two frames and exit 70. **Product code (small); can wait for stage 2.**

### N4 — Minor — the F2 text says something the lock does not do
- **What is wrong:** README and docstring: "when standard input ends before it is whole, the exit code is 70 and no
  whole last frame follows". With the lock, standard input that ends while the last frame is being written (not yet
  whole) gives a whole frame and 0: closing at the first byte of an 8 MB `done` and at its half gave 0 with a whole
  frame in 12 of 12 runs (`S1-look-3-probe-f2.out`). The exit code and the frame still agree. The ruling's own sentence
  has the same wording. Also, exit 70 also means "the reader of standard output went away", which the text does not say.
- **Fix:** "when standard input ends before the helper has begun to write the last frame". **Text only.**

### N5 — Minor — the smoke test records the phase of each kill but does not assert it
- **What is wrong:** with `ONE_JOB_RECOGNISING_ABOVE = 0` (the ruling's literal reading), (b ii) kills at progress 0.02
  (before the model's load) and (b iii) at 0.05, and every check passes (`S1-look-7`, variant `threshold0`). So the
  0.05 that makes (ii) and (iii) land "while recognising" has no check. Check (c) waits for a value `>= 0.05` (the model
  loaded, before the first segment) while its comment says "while the helper recognises" and its detail says
  `recognising: True`.
- **Fix:** assert `phaseAtKill > 0.05` for (b ii) and (b iii); in (c) wait for `> 0.05` or rename. **Developer code only.**

### N6 — Minor — (b i) compares the pid only when `accepted` has come, and an `accepted` without `pid` passes it silently
- **What is wrong:** `same_pid = named == oj.proc.pid or (how == "starting" and named is None)`: "no `accepted` yet"
  and "`accepted` without `pid`" look the same. (a), (b ii), (b iii) and (c) always compare, and a missing `pid` fails
  them, so a launcher still fails the run; only (b i) can pass for it on its own (as the fixer says, a frozen program may
  well reach `accepted` after 1 s).
- **Fix:** distinguish the two cases (an `accepted` frame present without a `pid` fails). **Developer code only.**

### N7 — Minor — the new tests leave a little to chance
- `test_input_closed_just_before_the_end_never_mixes_the_codes` does not assert that both outcomes (0 and 70) were seen;
  it would pass if every run ended with 70. My 150-run probe shows both happen (done: 128 × 0, 22 × 70; failed:
  147 × 0, 3 × 70).
- The R36 test is caught by a different assertion from run to run (here `"accepted" not in out`; the fixer saw the
  exit-code assertion): under the mutation it races with `communicate` closing the input. Both are assertions.
- L3 is caught only by the 20-run race test (N2).
- No test depends on a fixed sleep for its verdict; all bounds are waits with time-outs (J6's 0.3 s sleep is the old one).
- **Tests only.**

### N8 — Minor (for stage 2) — what PR_SET_DUMPABLE 0 takes away
See §3.4: on Linux, a non-root process of the same user can no longer list the helper's open files or read its
environment, maps, I/O counters, `exe` or `cwd`; `lsof -p` lists nothing and `lsof <file>` silently leaves the helper
out. Nothing in this branch needs those; the next stage must not rely on them (question C).

## 3. The attacks

### 3.1 F2 (`S1-look-3-probe-f2.out`, `S1-look-4-probe-stuck.out`)
- Small last frame, standard input closed 0 to 3 ms after `accepted` while a job of 0 to 4 ms ends, 150 runs each:
  `done`: 128 "whole frame, 0" and 22 "70, no whole frame"; `failed`: 147 and 3. No mix, no other code, no hang, no
  traceback. Each run under 0.2 s.
- 8 MB `done`, slow reader (64 KB every 3 ms), standard input closed at `accepted` (job 0 to 2.5 ms, and 50 ms): 12 ×
  "70, none"; at the first byte of `done` and at its half: 12 × "0, whole".
- Stuck reader: see N1. Doubt (i) is real: with a live engine that stops reading and closes standard input, the helper
  lives until the read end closes (exit 70 in 4 ms), it is killed, or (Linux) its parent dies; on a Mac with the read
  end held elsewhere, it lives on after its parent.
- Standard OUTPUT closed while standard input stays open: during the recognition: the next progress frame fails, the
  job ends `failed` (BrokenPipeError, type only in the log), the last frame fails: exit 70. After `accepted`, before the
  last frame (`done` and `failed`): exit 70. Before `accepted` or a refusal: exit 1 with a traceback (N3). The helper
  ends every time. (My first version of this probe closed the descriptor while my own reader thread was blocked in
  `read` on it, which keeps the pipe open; its results in `S1-look-4` and `S1-look-probe-f2stuck-outclosed-lastexc.log`
  for "outclosed" are wrong; the corrected run is `S1-look-5`.)
- An exception inside `send_last_frame`: before the lock (a result json cannot write): exit 1, no frame; after the lock
  (SIGINT, SIGTERM during an 8 MB write): -2 / -15 with a half frame. The lock stays held but the process ends.

### 3.2 F3 (`S1-look-2-probe-f7-f3.out`)
Bytes that are not UTF-8 (inside a string, a Latin-1 line), a NUL outside strings and raw inside a string, an escaped
NUL in `input`, invalid JSON of exactly 1 MiB, one byte over, a valid line of 1 MiB with CRLF ("too long"; 1 MiB − 1
with CRLF runs), params.model nested 900 deep, `parent` as 1e400, 5000 digits, NaN, true, false, the real pid as a
float, a string, 0, −1, null, a list, duplicate keys (last one wins, as in the worker's `POST /jobs`), an empty line,
CR LF only, spaces only, two requests on one line, a JSON string, number or null, a relative or numeric `input`,
`params` a list, params.model an object, params.language a list or a word, a type naming the word: each ONE `refused`
with exit 2 and a fixed message. `parent` 2**64 and 2**31−1: exit 70 with no frame (Linux). A lone surrogate in
`input`, a BOM, a UTF-16 line, 500-deep and 5000-deep nesting inside `params` (json reads them): run (exit 0), as
before. No traceback and no word of the request in any frame or log.

### 3.3 F7
The `accepted` pid equals the started pid for `-c main()`, `python -m ao_worker.one_job`, `packaging/entry.py
--one-job` (the reviewer's exec stand-in) and the fake-speech script. The smoke test compares it in (a), (b ii), (b iii)
and (c) always, in (b i) only once `accepted` has come (N6). With the fixer's Mac-like forking stand-in every one of
(a), (b i), (b ii), (b iii) and (c) fails on the pid (`S1-look-8`).

### 3.4 Question C, as a NON-ROOT user (proved by a run, `S1-look-6-dumpable.log`)
`S1-look-dumpable.py` (run as root) starts a watcher as uid/gid 65534 (`nobody`, setuid in the child before exec); the
watcher starts the helper (also nobody), sends no request (the helper is hardened before it reads one), and tries each
outside look. Control: the same with the dumpable call made harmless.

| Look | Dumpable 0 (this branch) | Control |
|---|---|---|
| `kill(pid, 0)`, `ps -o stat= -p` (smoke `alive()`) | works | works |
| `ps -A -o pid=,ppid=` (smoke `descendants()`) | works | works |
| `/proc/pid/stat`, `status`, `limits`, `cmdline`, `task/<tid>/children` | readable | readable |
| `/proc/pid/environ`, `maps`, `io`, `mem` | **denied** | readable (`mem`: I/O error) |
| `listdir /proc/pid/fd`, `readlink fd/0`, `fdinfo` | **denied** | works |
| `readlink /proc/pid/exe`, `cwd` | **denied** | works |
| `lsof -p pid` | **lists no descriptor, no error** | lists 5 |
| `lsof /dev/null` names the helper | **no (silently)** | yes |

What this branch's tests and smoke test look at from outside: the smoke test's `alive()` (kill 0, `ps -o stat`) and
`descendants()` (`ps -A`) still work for a non-root user; every test in `test_one_job.py` reads its facts INSIDE the
helper (`getrlimit`, `PR_GET_PDEATHSIG`, `PR_GET_DUMPABLE`, `fstat(0)`) or from its frames, so a non-root build run
can do all of it. (`test_api.py` reads `/proc/<pid>/environ`, `cmdline` and `fd/0`, but of the long-lived worker and
its tools, which are not hardened.) For the NEXT stage: on Linux, as the (non-root) user, the engine and its tests can
no longer list a live helper's open files (`/proc/<pid>/fd`, `lsof -p`), read its environment, or attach a debugger.
A test "a killed helper left no file open" cannot look at the helper's descriptors before the kill, and a check of
the form "no process holds file X" (`lsof X`, `fuser X`) would pass without seeing the helper at all. After a SIGKILL
the kernel has closed all of the helper's descriptors anyway; such a test has to check other holders (children: there
are none) or the files themselves. On macOS there is no such flag. Root (and so this machine) sees everything.

### 3.5 F5 and F6 against the source program (`S1-look-7`, `S1-look-8`; real `tiny` from `probes/hf`, read only, unchanged)
- `normal`: PASSED in 41 s: `one-job: kill to exit max 32 ms; parent killed, child gone in 6 ms; worker still
  answering; load tiny 780 ms`. Phases at the kills: (b i) `accepted` (decoding), (b ii) 0.065, (b iii) 0.0903.
- `forking`: FAILED in 4 s, every number `n/a`. `forking-mac`: FAILED in 58 s on the pid in (a), (b i–iii), (c);
  line `n/a` except `load tiny 670 ms`. `short`: FAILED in 16 s, (b iii) "ended by itself before the kill".
- Every number is measured on the helper: `killMax` only when all three kills compared equal (or (b i) before
  `accepted`), `orphan` only when the pid matched, `load` from the helper's own frames in (a) (it is printed even when
  the pid differs, because those frames are still the helper's).
- 0.05: `transcribe.run` sends 0.02 after decoding and the voice filter, 0.05 after `_load_model`, and then
  `0.05 + 0.9 × segment end / duration` for each recognised segment. `OneJobContext` sends a frame per whole percent, so
  the first frame above 0.05 is the first of percent 6 (about 6.7 s of the 602 s clip recognised), observed 0.065. A
  value above 0.05 cannot come before the first segment. The fixer's claim is true.

## 4. Mutations (one at a time; `<scratch>/S1-look-mutate.py`; logs `S1-look-m<id>.log`; test file `tests/test_one_job.py` unless a smoke variant is named)

| # | Mutation | Result |
|---|---|---|
| R11 | `harden()` moved after the request is parsed | caught: `test_one_job_hardening_runs_before_the_request_is_read` (assertion "core files still allowed while the request is read") |
| R35 | `os.read` in `read_request` without `except OSError` | caught: `test_a_read_error_on_the_life_line_before_the_request_is_its_end` (`assert 1 == 70`) |
| R36 | fixture script without `[ "$#" -eq 1 ]` | caught: `test_the_fake_speech_script_runs_the_helper_only_for_exactly_one_job` (assertion `"accepted" not in out`; which assertion fires depends on a race, N7) |
| F2 probe | b448e4e's ending (life line without the lock, `main` returns) | caught: the slow-shutdown test and the 20-run test ("exit 70 after a whole last frame") |
| L1 | life line without `_THE_END.acquire()` | caught: the same two tests |
| L2 | `send_last_frame` without the lock | caught: the 20-run test and never-mix [small frame] |
| L3 | the lock taken after the write and flush | caught by the 20-run test only (a race) |
| L4 | `frames.flush()` left out | not caught; equivalent (line buffering flushes at the newline) |
| L5 | lock released before `os._exit(0)` | **NOT caught** (N2) |
| L6 | `except Exception` narrowed back to `ValueError` | caught: both deep-nesting cases |
| L7 | dumpable call removed | caught: `test_harden_makes_the_process_not_dumpable` |
| L8 | dumpable with value 1 | caught: the same |
| L9 | `PR_SET_DUMPABLE = 3` | caught: the same |
| L10 | `pid` = `os.getppid()` | caught: J1 and `test_the_fake_speech_script_runs_one_job` |
| L11 | `send_last_frame` without `except OSError` | **NOT caught** (N2) |
| L12 | no flush of stray output before the last frame | **NOT caught** (N2) |
| L13 | life line waits 1 ms for the lock, then exits 70 anyway | caught: the 20-run test |
| S1 | smoke (a) without the pid comparison, `forking-mac` | (a) PASSES; the run still fails on (b i–iii) and (c) |
| S2 | smoke (b) `same_pid = True`, `forking-mac` | (b i–iii) PASS and the line prints the launcher's "kill to exit max 1 ms"; the run still fails on (a) and (c) |
| S3 | smoke (c) without the pid comparison, `forking-mac` | (c) PASSES; the run still fails on (a) and (b) |
| S4a | smoke `wait_for` without the end-of-output signal, `forking` | still fails in 3 s (`gone()` covers it) |
| S4b | smoke `wait_for` without `gone()`, `forking` | fails in 123 s instead of 4 s ((c) waits 120 s: the parent lives, so its output never ends) |
| S4 | both removed | **not run**: it would wait 120 s + 600 s, over the ten-minute limit |
| T0 | `ONE_JOB_RECOGNISING_ABOVE = 0` (`threshold0`) | **NOT caught**: PASSES, kills at 0.02 and 0.05 (N5) |

The smoke-test mutations are caught only by running the smoke test with a stand-in by hand; no automated test covers
`smoke_test.py`'s one-job code, and each pid comparison is the only guard of its own check.

## 5. What I could not check
- A real Mac, and the packaged (frozen) program: N1 and the (b i) timing are shown on the fixer's emulation only.
- A whole job (with the real model) run as a non-root user under PR_SET_DUMPABLE 0: the scratch folder (and the model in
  it) is readable by root only, and I did not copy the model elsewhere. My non-root run covers the helper up to its
  request. A process may always read its own `/proc/self` entries, so I expect no change; the GitHub runs will show it.
- The worker's whole suite (the brief asks for single files): I ran `test_one_job.py` (48 passed, and in 17 mutation
  runs) and `test_packaging_entry.py` (7 passed).

### Children without the variable
`smoke_test.clean_env` builds the environment from nothing, so the long-lived worker, every helper (through
`one_job_env`), the parent of check (c) and its helper get no `ORT_DISABLE_TELEMETRY`; the fixer's driver
`S1-fix-smoke.py` uses it as it is. My driver `S1-look-smoke.py` wraps `clean_env` to add the variable (the smoke test's
code is unchanged). In `test_one_job.py` every child copies `os.environ`, so the variable reaches it.

## 6. Questions for the coordinator
A. N1 (a stuck last frame keeps a Mac helper alive): (a) the life line waits a bounded time for the lock, then exits 70
   in any case, with a test; (b) a stage-2 rule: the engine reads the helper's standard output until the end or kills it,
   and never gives that pipe to another process; (c) accept. **I recommend (a)**, with (b) written into the protocol too.
B. N2 (guards without tests): (a) tests now, before merge; (b) with stage 2. **I recommend (a)** for the `except OSError`
   (a closed standard output is a probe that already works) and the stray flush; L5 may stay a note.
C. N8 (stage 2 under PR_SET_DUMPABLE 0): (a) say in stage 2's brief that the engine's tests cannot list a live
   helper's files on Linux as non-root and must not use `lsof`/`fuser` to prove "nobody holds this file"; (b) make the
   dumpable call switchable for tests (an environment variable) — this weakens the guard; (c) nothing. **I recommend (a).**
D. N3, N4, N5, N6, N7: (a) the fixer does them in this round (text, small smoke changes, one small product catch);
   (b) N4 and N5 now, the rest with stage 2. **I recommend (b).**
