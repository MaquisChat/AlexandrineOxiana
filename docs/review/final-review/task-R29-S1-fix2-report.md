# Second fix report: round 29, stage S1 (`ao-worker --one-job`)

Second fixer's report. Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-825`, branch `r29-s1-one-job`.
At the start: HEAD 52c0719, branch r29-s1-one-job, `status --short` empty (checked). At the end: HEAD **b6bbe88**, four
commits on 52c0719, not pushed. `<scratch>` = `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29/`.
My files there, all named `S1-fix2-*`: `S1-fix2-mutate.py` (one text replacement in one file, one pytest run, the
file's exact earlier bytes written back, `git status --short` printed), `S1-fix2-smoke.py` (a copy of
`S1-look-smoke.py` with one variant added), `S1-fix2-worker-nopid` (a stand-in launcher), and the logs
`S1-fix2-1` to `S1-fix2-14` and `S1-fix2-m<id>.log`. I changed no `S1-rev-`, `S1-fix-` or `S1-look-` file and not
`probes`. Every command that started the worker's Python carried `ORT_DISABLE_TELEMETRY=1` at its front; the smoke
driver adds it to `clean_env`'s environment as `S1-look-smoke.py` does (smoke_test.py was not changed for this).

## Each ruled point

| Point | Status | Commit |
|---|---|---|
| N1 bounded life-line wait (product) | **done** as ruled | 4fb390a |
| N2 guards' tests (tests only) | **done** | ff3cf31 |
| N3 70 when `accepted`/`refused` cannot be written (product) | **done** | 744cc0d |
| N4 text | **done** (README and docstring) | 4fb390a |
| N5 smoke: recognition asserted at (b ii)/(b iii); (c) waits for > 0.05 | **done** | b6bbe88 |
| N6 smoke: `accepted` without `pid` fails every check | **done** | b6bbe88 |
| N7 deterministic 70 side; never-mix comment; R36 one fixed assertion | **done** | ff3cf31 |
| N8 | nothing in code (the sentence is in N4's text) | — |

## N1 (4fb390a), with N4's text

**Change in `one_job.py`** (+51 −19 in this commit including the docstring):
- new module names: `_LAST_FRAME_WHOLE = threading.Event()` (set by the main thread right after the last frame's
  flush, before its exit with 0), `_exit = os._exit` (the ends of the process under a module name, so tests can
  patch them), `LIFE_LINE_GRACE_S = 1.0`.
- `watch_life_line`: after the read loop, `if _THE_END.acquire(timeout=LIFE_LINE_GRACE_S): code = 70` (the last frame
  not begun) `else: code = 0 if _LAST_FRAME_WHOLE.is_set() else 70`; then `_exit(code)`.
- `send_last_frame`: `_exit(70)` in the `except OSError`; in an `else:` branch `_LAST_FRAME_WHOLE.set()` then
  `_exit(0)`. The lock is still taken before the write and never released.
- The comment above `_THE_END` now says what the lock gives after N1.

**Tests** (in `tests/test_one_job.py`; the test `Helper` gained `pause_reading_when` / `resume_reading`: its reader
stops reading at a predicate on the bytes so far, the pipe stays open, and reading resumes at `resume_reading` or
after the process's end):
- (i)+(ii) `test_input_closed_while_an_unread_last_frame_is_written_exits_70[this system | mac-like]`: a 4 MB `done`
  (`QUICK_JOB`), the reader stops at the first bytes of `{"event": "done"`, standard input is closed, nothing more is
  read: `h.wait(5)` (it kills the helper and fails if it has not ended), exit 70, no whole last frame, no traceback.
  `mac-like` adds the prelude `MAC_LIKE` (`one_job.sys.platform` = "darwin").
- (iii) `test_input_closed_while_the_last_frame_is_written_and_then_read_exits_0`: the same start, then the reader
  takes the rest at once: exit 0, the whole frame parses, its text is 4 MiB long.
- (iv) `test_the_life_line_s_end_while_the_last_frame_is_written`: in-process; `one_job._exit` patched to record,
  `_THE_END` replaced by a lock of the test's own (monkeypatch), held by another thread; `watch_life_line` run on an
  ended pipe in a thread (joined with 10 s): mark set → 0, mark clear → 70, each after ≥ 0.9 × the grace time; the
  lock free → 70 at once and the lock kept (then released). The holder is never released while a life-line thread
  is still stuck, so a missing mend can never reach a real exit later.
- extra, same commit: `test_the_last_frame_is_marked_whole_only_after_its_flush` (in-process: the mark is clear at
  the write and the flush, set at the exit with 0). Not asked by name; it covers the flag N1 introduced.
- First failure: run 1 before any product change (`S1-fix2-2-N1-red.log`, 4 failed, 49 passed, 22.0 s): (i) and
  (ii) `AssertionError: the one-job process did not end within 5 s`; (iv) and the mark test `AttributeError: ... has
  no attribute '_exit'`. I then added only the names (`_exit`, the mark, set in `send_last_frame`; life line
  unchanged) and ran again (`S1-fix2-3-N1-red-names.log`, 3 failed, 50 passed, 32.5 s): (i), (ii) as before; (iv)
  `AssertionError: the life line still waits for the lock 10 s after its end`. (iii) passed before the mend, as
  expected (the old lock never gives 70 there).
- Green: 53 passed, 16.0 s (`S1-fix2-4`); after the text, 53 passed, 19.1 s (`S1-fix2-5`).
- Mend taken out and variants (`S1-fix2-mutate.py`, whole file each, file restored, status empty each time):

| id | mutation | result |
|---|---|---|
| N1out | `_THE_END.acquire()` without time-out (the mend out) | caught: (i), (ii) "did not end within 5 s"; (iv) "still waits for the lock" (3 failed) |
| N1always70 | after the grace time always 70 | caught: (iv) `[70, 70] == [0, 70]` |
| N1always0 | after the grace time always 0 | caught: (i), (ii) `assert 0 == 70`; (iv) `[0, 0] == [0, 70]` |
| N1nograce | grace 0.001 s | caught: (iii) `'none' == 'done'` (exit 70); (iv) the time assertion |
| N1markearly | mark set before the write | caught: (i), (ii) `0 == 70`; the mark test |

**N4 text** (docstring and README): the life line's end gives 70 at once unless the last frame has been begun; the
helper is gone at most about a second after its standard input ended; before the last frame is begun: 70 and no
last frame; while it is written: the whole frame and 0 if the reader takes it within one second, else 70 and the
frame may be cut; 70 also means the reader of standard output went away; a caller trusts `done` only with 0; the
caller's side as a three-item list (reads standard output to its end or kills; never hands that pipe on; keeps
standard input open while it wants the result); and the sentence on what `PR_SET_DUMPABLE` 0 takes away
(`/proc/<pid>/fd`, `environ`, `maps`, `exe`, `cwd`; `lsof` silently leaves the helper out).

## N3 (744cc0d)

- Change: new `send_frame_or_end(out, body)`: `frame(out, body)` inside `try/except OSError: os._exit(70)`; used for
  the `refused` frame and the `accepted` frame (2 call sites; +11 −2 lines). Progress frames and the last frame
  unchanged.
- Test first: `test_standard_output_closed_before_the_first_frame_exits_70[accepted | refused]` (the `Helper` gained
  `read_output=False`, so no thread holds the read end and closing it is real): standard output closed before the
  request (or `not json`) is sent: exit 70, no "Traceback", the recording's word not in the logs, the job not run.
- First failure (`S1-fix2-6-N3-red.log`, 2 failed, 53 passed, 20.2 s): `assert 1 == 70` with `BrokenPipeError` at
  `frame(frames, {"event": "accepted", ...})` in the traceback (and the same for `refused`).
- Green: 55 passed, 16.3 s (`S1-fix2-7`). Mend out: N3out (`refused` back to `frame`): `[refused]` fails `assert 1 ==
  70`; N3outB (`accepted` back to `frame`): `[accepted]` fails `assert 1 == 70` (`S1-fix2-mN3out.log`,
  `S1-fix2-mN3outB.log`).

## N2 and N7 tests (ff3cf31, tests only)

- N2 (a) `test_standard_output_closed_before_the_last_frame_exits_70`: the job waits for a go file; the test reads
  `accepted`, closes standard output for real, writes the go file: exit 70, no traceback. **L11 caught**: `assert 1 ==
  70` (`S1-fix2-mL11.log`, only this test fails).
- N2 (b) `test_stray_output_still_buffered_reaches_the_logs_before_the_end`: `Helper(unbuffered=False)` (no
  `PYTHONUNBUFFERED`); the job prints a line without flush; exit 0, `done`, the line on standard error. **L12
  caught**: the line is missing from standard error (`S1-fix2-mL12.log`, only this test fails).
- N2 (c) `test_the_last_frame_is_written_and_the_exit_called_with_the_lock_held`: in-process, a lock of the test's
  own, a frames object recording `_THE_END.locked()` at write and flush, `_exit` patched to record it at the exit:
  `[("write", True), ("flush", True), ("exit 0", True)]`; the lock released at the end. **L3 caught**
  deterministically by it (`('write', False)`), and also by the race tests and N1 (iii) (4 failed,
  `S1-fix2-mL3.log`); **L5 caught** by it alone (`('exit 0', False)`, `S1-fix2-mL5.log`).
- N7 `test_input_closed_while_the_job_still_runs_exits_70_every_time`: 5 runs; the job sends progress 0.5 and goes on
  for 60 s; standard input closed at that progress frame: exit 70 every time, no whole last frame, frames
  `accepted, progress`. Shown to catch a life line that no longer ends the process (`LLnoexit`: "did not end within
  30 s"; 8 tests failed in that run, 183 s, `S1-fix2-mLLnoexit.log`).
- The never-mix test is unchanged in its body; its docstring now says it proves "never a mix" and not that both
  outcomes occur, and names the deterministic tests of each side.
- R36 test: standard input now stays open until the process has ended (output read on a thread, `p.wait(60)`), so
  under the mutation the helper runs the whole job and exits 0 instead of racing with a closing input. **R36 caught
  by the same assertion in 3 of 3 runs**: `AssertionError: exit 0, output b'{"event": "accepted", ...` / `assert 0 ==
  2` (`S1-fix2-mR36.log`).
- Run: 59 passed, 20.7 s (`S1-fix2-8`).

## Smoke test: N5 and N6 (b6bbe88)

- New constant `ONE_JOB_MODEL_LOADED = 0.05`; `ONE_JOB_RECOGNISING_ABOVE = ONE_JOB_MODEL_LOADED` stays the wait
  threshold of (b ii)/(b iii). New `OneJob.accepted()` and `OneJob.last_progress()`.
- N5: (b ii) and (b iii) record the last progress value just before the kill and fail unless it is above
  `ONE_JOB_MODEL_LOADED` (fixed, so a lowered wait threshold cannot pass), with the detail `notRecognising: "the last
  progress value before the kill was X, not above 0.05: the recognition had not begun"`. (c) waits for a value above
  `ONE_JOB_MODEL_LOADED` (was `>= 0.05`), 120 s as before.
- N6: `same_pid = named == pid or (how == "starting" and not oj.accepted())`; (a), (b ii), (b iii), (c) already
  failed on a missing pid.

Runs (my driver `S1-fix2-smoke.py`, the source worker through `packaging/entry.py` via `S1-rev-worker`, the real
`tiny` read from `probes/hf` with `HF_HOME` set to it and `HF_HUB_OFFLINE=1`; "probes/hf unchanged: True" each time):
- `normal` (`S1-fix2-9`): **PASSED in 49 s**. The line as printed here:
  ```
  one-job: kill to exit max 33 ms; parent killed, child gone in 36 ms; worker still answering; load tiny 341 ms
  ```
  Phases at the kills: (b i) `accepted`, (b ii) 0.0751, (b iii) 0.0903; (c) `recognising: True`.
- `threshold0` (`S1-fix2-10`): **FAILED in 26 s**, on N5:
  ```
  FAIL one-job (b ii): ... 'phaseAtKill': '0.02', ... 'notRecognising': 'the last progress value before the kill was 0.02, not above 0.05: the recognition had not begun'
  FAIL one-job (b iii): ... 'phaseAtKill': '0.05', ... 'notRecognising': 'the last progress value before the kill was 0.05, not above 0.05: the recognition had not begun'
  ```
  (c) passed there (it no longer uses the wait threshold). The line still printed `kill to exit max 33 ms`: those
  kills were measured on the helper; only their phase was wrong.
- `nopid` (`S1-fix2-11`, stand-in `S1-fix2-worker-nopid`: `exec`, the `accepted` frame sent without `pid`): **FAILED
  in 47 s on every check**: (a) `pidNamed: None`; (b i) `pidNamed: None` with `phaseAtKill: 'accepted'` (so
  `accepted` had come); (b ii), (b iii), (c) `pidNamed: None`. Line: `kill to exit max n/a ms; ... child gone in n/a
  ms; ...; load tiny 351 ms`.
- "processes left: []" after each variant.

## Runs

| Run | Result |
|---|---|
| `S1-fix2-1` baseline one-job file | 48 passed, 12.7 s |
| `S1-fix2-2` N1 red (tests only) | 4 failed, 49 passed, 22.0 s |
| `S1-fix2-3` N1 red (names only) | 3 failed, 50 passed, 32.5 s |
| `S1-fix2-4` N1 green | 53 passed, 16.0 s |
| `S1-fix2-5` N1 green with the text | 53 passed, 19.1 s |
| `S1-fix2-m{N1out,N1always70,N1always0,N1nograce,N1markearly}` | 3 / 1 / 3 / 2 / 3 failed; 33.0 / 19.6 / 18.8 / 12.8 / 17.9 s |
| `S1-fix2-6` N3 red | 2 failed, 53 passed, 20.2 s |
| `S1-fix2-7` N3 green | 55 passed, 16.3 s |
| `S1-fix2-m{N3out,N3outB}` | 1 failed each, 17.8 / 20.5 s |
| `S1-fix2-8` N2 + N7 tests | 59 passed, 20.7 s |
| `S1-fix2-m{L3,L5,L11,L12}` | 4 / 1 / 1 / 1 failed; 12.8 / 18.4 / 18.3 / 18.9 s |
| `S1-fix2-mR36` (3 runs, `-k`) | 1 failed each run, same assertion, 3.1 s in all |
| `S1-fix2-mLLnoexit` | 8 failed, 51 passed, 183 s |
| `S1-fix2-9/10/11` smoke normal / threshold0 / nopid | PASSED 49 s / FAILED 26 s / FAILED 47 s, as wanted |
| `S1-fix2-12` final `tests/test_one_job.py` | **59 passed, 16.2 s** |
| `S1-fix2-13` final `tests/test_packaging_entry.py` | **7 passed, 0.5 s** |
| `S1-fix2-14` `node --test scripts/build-sidecars.test.mjs` | **11 passed, 0 failed, 0.1 s** |

No test failed by a time-out except where a mutation made it so; nothing needed a second run. The worker's whole
suite was not run (as the brief says).

## Outside the bounds / things found

- Nothing changed outside `one_job.py`, `smoke_test.py`, `README.md` and `tests/test_one_job.py`. The fixture
  script, `jobs.py`, `entry.py`, the spec and the workflows are untouched.
- No new sentence a person sees on a screen; the helper's logs are unchanged.
- The README's smoke-test paragraph does not mention the new "recognition had begun" assertion; I left it, as no
  ruling asks for it.

## What I am unsure of

1. **A tiny window remains in N1** as ruled: if the grace time runs out exactly between the main thread's flush and
   its setting of the mark (a few bytecodes, only after a last frame that took more than a second to write), the life
   line ends with 70 after a whole frame. The caller then distrusts a whole `done` (safe, per N4's sentence), but
   "70 with no whole last frame" is no longer absolute; the docstring says "the frame may be cut", not "never whole".
2. **The Mac-like emulation** proves only the helper's own code paths with `sys.platform` "darwin" as the module sees
   it (no PR_SET_PDEATHSIG, no getppid check, not dumpable not set). It runs on Linux: pipe sizes, `os.read`/write
   semantics, signal and thread behaviour are Linux's. In test (ii) the parent (pytest) stays alive, so it does not
   exercise the parent's death at all; it shows only that the bounded wait does not depend on the Linux guards. A
   real Mac run is the proof.
3. **Bounds on a busy machine**: (iii) relies on the reader taking 4 MB within the one-second grace time (it took
   well under that here); test (iv) waits the full grace time three times (about 2 s per run).
4. **(c) in the smoke test** waits for a value above 0.05 but does not assert it (not asked); with the 120 s wait it
   reports "the helper or its parent ended before the recognition began" when no such value came.
5. The extra test of the mark (`..._marked_whole_only_after_its_flush`) is mine, not named in the rulings.

## Processes

After every run I checked `ps -eo pid,ppid,etime,args` for `one_job`, `one-job`, `entry.py`, `S1-fix2`, `pytest`,
`ao_worker`: nothing of mine was left (the last check, after the final runs, printed no line). Each smoke variant
printed "processes left: []".

## Final state

`git -C /home/user/AlexandrineOxiana/.claude/worktrees/fr-825 status --short`: empty.

```
b6bbe88 media worker smoke test: one-job kills assert the recognition had begun; an accepted frame without pid fails
ff3cf31 media worker tests: the one-job helper's guards around its last frame, and the 70 side without chance
744cc0d media worker: the one-job helper ends with 70 when its first frame cannot be written
4fb390a media worker: the one-job helper ends within a second of its life line's end, even inside an unread last frame
52c0719 media worker smoke test: one-job checks end at once, and kill at three named moments
9378a9f media worker: the one-job helper names its own pid; the smoke test compares it
10c8fcb media worker: the one-job helper is not dumpable on Linux
c3ceb68 media worker: the one-job helper's exit code agrees with its last frame
c331e8d media worker: a request line that cannot be parsed for any reason is refused
e2a29e4 media worker tests: hardening before the request, read errors, the fixture's one argument
b448e4e media worker: `ao-worker --one-job`, its smoke checks and the fake-speech script
26d2d60 media worker: one transcription in a process of its own (ao_worker.one_job)
```

Files changed against 52c0719 (`git diff --numstat`): `one_job.py` +50 −14, `smoke_test.py` +28 −7, `README.md`
+20 −6, `tests/test_one_job.py` +301 −9 (399 insertions, 36 deletions in all). Not pushed. Scratch files kept as evidence; none
removed.
