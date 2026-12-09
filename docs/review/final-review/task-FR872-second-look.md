# FR-872 second look: the fix round 43a7b26..a2a9905

**Verdict: NOT READY.** The product guard holds: I found no way, with the mend in place, for the library to write its files or try to send on a user's computer. But the smoke test's control (developer code) can still remove a file it did not create under a real home, and can still pass while blind. Both come from one cause: a "before" walk that is cut short by its 5-second budget. The fix is small and stays inside `packaging/smoke_test.py` and its tests.

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-821`, branch `fr-872-telemetry-off`.
- At the start: HEAD a2a9905, `status --short` empty (checked).
- At the end: the same (checked after every mutation and at the end).

I committed nothing, pushed nothing and used no stash. Every mutation printed "restored: True".

`<scratch>` means `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29/`. All my files there start with `FR872s-`:
- `FR872s-netns.py`: a copy of `FR872r-netns.py`.
- `FR872s-mutate.py`: a copy of `FR872f-mutate.py`. It prints its old name "FR872f-mutate" in the logs.
- `FR872s-smoke.py`: a copy of `FR872f-smoke.py`, plus two hooks that act only when set:
  - `FR872S_CUT_FIRST_WALK`: the control's first walk is given a budget of 0 s, which the code's own deadline then cuts short;
  - `FR872S_PRE`: a file written before `main()`.
- `FR872s-runsmoke.sh`: one smoke run inside the empty namespace. It always gives the control a stand-in real home (`FR872F_REALHOME`), never `/root`.
- `FR872s-mutpy.sh`: one mutation, then one test file, inside the namespace.
- `FR872s-control-probe.py`: the control with a stand-in real home and stand-in children that load nothing (cases A to G).
- `FR872s-planted.py` and the launchers `FR872s-worker`, `-worker-sc`, `-worker-oj`, `-worker-put2`, `-worker-unl`.
- `FR872s-mut/`: the old and new text of each mutation.

## How every run was kept safe

- Every Python run started with `ORT_DISABLE_TELEMETRY=1 unshare -n /usr/bin/python3 -I <scratch>/FR872s-netns.py …`. That covers the pytest runs, the probes, the smoke runs and the mutations. Each log's first line reads "loopback up; outside unreachable".
- The node tests ran outside the namespace. They start no Python.
- The control never ran against `/root`. Every smoke run and probe used a stand-in real home.

The real folders were unchanged. `FR872s-times-start.txt` and `FR872s-times-end.txt` are identical (diff: SAME):

| Path | Time |
|---|---|
| `/root/.cache/Microsoft/DeveloperTools/.onnxruntime/` | 2026-12-09 02:12:11.827618881 |
| `deviceid` in it | 2026-10-27 19:48:29 |
| `onnxruntime.db` in it | 2026-12-09 02:12:11.827618881 |
| `/tmp/.ses` | 2026-10-27 19:48:29 |

## 1. The ruled points

| Point | As ruled? | My evidence |
|---|---|---|
| I-1, the control's child bounds its own life | **yes**, with one hole (I-2 below) | `control_child()` puts `CONTROL_WATCHDOG` (`setitimer` 2.5 s, plus a daemon `Timer` 2.6 s → `os._exit`) before `import onnxruntime`. The parent takes `t0` before `Popen`, waits at most 5 s for the line (`reader.join(CONTROL_LINE_WAIT_S)`), kills, and fails `inTime` when the line is late or missing, or when the child lived more than 3 s. Tests: late line (`FR872s-1`, 3.5 s); "gone by itself", sleeping and holding the interpreter lock (2.5 s each). The hole: with SIGALRM inherited as *ignored*, a child that holds the interpreter lock lives 8.9 s (`FR872s-11`). |
| I-1, U3 | **yes** | `_bounded_child` measures from the start and waits at most 5 s. Mutation t2 (no watchdog) is caught by `…[line-too-late]` (`FR872s-59`). |
| I-2, fresh listing right before the child; remove only its own | **built**, but not holding in two reachable cases | The comparison is against `first`, because the control now runs first (justified). Case 4 fails and removes nothing (mutation s3 caught, `FR872s-42`). But it **removes pre-existing files** after a cut-short walk (C-1), and **files another process writes** during the child's life (C-2). |
| I-2, folders it made, once empty | yes | Probe G (`FR872s-12`) keeps a folder that already existed. Probe A (`FR872s-10`) leaves pre-existing folders. |
| I-3/A 1, the control first | yes | `main()` lines 1370-1379. |
| I-3/A 2, widened walk | yes | `control_roots()`, `named_files()`: depth 6, 5 s budget, unreadable folders named, completeness recorded. **But completeness is used only for removing folders, never for files** (C-1). |
| I-3/A 3, the program checked at the revealed places | yes | `check_telemetry_files(res, label, home, tmp)` for the self-check, run 1, run 2 and one-job; real places through `real_listing(real_extra)`. Self-check plant (`FR872s-26`) and one-job plant (`FR872s-27`) each fail only their own check. |
| I-3/A 4, fail when no file was seen | yes, **but defeatable** | The case-5 test passes. The guard can be defeated by a cut-short first walk (I-1 below, `FR872s-25`). |
| The `telemetry:` line: seconds watched and where the control wrote | yes | `FR872s-20`: `telemetry: no file, no request in 46 s watched (at least 25); control wrote fresh home/.cache/Microsoft/DeveloperTools/.onnxruntime, fresh tmp/.ses (lived 134 ms)`. |
| B, the self-check watched | yes, **no test** | Six proxy variables plus `NO_PROXY` empty, and the check "self-check: no network request during its whole life". Mutations s7 and s15 are not caught by any test (I-3 below). |
| C, two README sentences | yes | README "The smoke test does not poll the program's sockets: the files are the fingerprint … The network checks are the second line and, outside Linux, see only requests that go through the proxy variables." |
| M-1 | yes | `is_model_download`, `expect=` and `expected` are gone. Run 1's take is a check, and the whole-life check takes every record. Mutation s11 plus the planted `hf.co.planted.invalid`: still FAILED, through run 1's whole-life check (`FR872s-55`). |
| M-2 | yes | `test_u2_long_lived_worker…`. The review's p10 fails it by assertion: "onnxruntime wrote its telemetry files in the long-lived worker", 5 paths (`FR872s-62`). |
| M-3 / D, `child_env` | yes | The diff is +4 lines in `child_env` only. The drop is case-insensitive, then forced to `"1"`. Mutations p1 (setdefault) and p2 (case-sensitive) are caught (`FR872s-56`, `-57`). test_api: 37 passed (`FR872s-2`). |
| M-4 / E | yes | `run()`, `capture()` and `findPython()` pass `env: childEnv()`. No caller of `run()` passes its own `env` (grep). `clean_env` and `control_env` hold no switch (the Python test). Mutations n1 and n2 are caught (`FR872s-6x-mut-n1-capturenoenv.log`, `…-n2-findpython.log`). |
| M-5 | yes | U5 docstring. |
| M-6 | yes | `smokeSteps()` and a regex on `main()`'s body. |
| M-7 | yes, **no test** | `watched` is in the check and the line, and fails below 25. Mutation s10 is not caught by any test (`FR872s-49`). |
| M-8 | yes | The one-job helpers have their own HOME and TMPDIR. Plant `FR872s-27`: only "one-job: none of …" FAILS. |
| M-9 | yes | The three README texts are as ruled. Strictly, `import os` (and `from __future__` in entry.py) still come before the switch, but that is the wording the ruling chose. |
| W1, warm-up | **yes, no test** | `CONTROL_WARM_UP`: with the switch, its own folder, `setitimer(8)`, 30 s timeout. `info["warmUp"]` holds `ended`, `ms`, `files` and `requests`, and the check "first load WITH the switch wrote no file and made no request" fails on files or records. Warm-up without the switch (s9) is caught by two tests (`FR872s-48`). Removing the check (s8) is **not caught by any test** (`FR872s-47`). |

## 2. Findings

### C-1, Critical (developer code: smoke_test.py, `telemetry_control`). After a cut-short first walk, the control removes files it did not create under the real home, and every check passes.

**What is wrong.**
- `walked = [f for f, v in after["files"].items() if before["files"].get(f) != v]` takes any file that the after-walk reached and the before-walk did not as "new".
- When the before-walk was cut short by its budget (`complete: False`) and the after-walk got further (warm disk), every pre-existing `deviceid`, `onnxruntime.db` or `.ses` past the cut counts as new.
- The removal guard (`f in fresh or f in before["files"] or … or not under the real home`) does not look at `before["complete"]`. So those files are deleted under the real home.
- This includes the shared `~/Library/Application Support/Microsoft/DeveloperTools/deviceid`, which other developer tools use. That folder comes second in the walk order, after `~/Library/Caches`, the largest root on a Mac.

**Evidence.**
- Probe case A (`FR872s-10-control-probe.log`): all 5 control checks PASS. `removedUnderRealHome: ['~/Library/Application Support/Microsoft/DeveloperTools/deviceid', '~/Library/Application Support/SomeApp/deviceid']`, both `exists=False`. The line says "control wrote … real ~/Library/Application Support/Microsoft/DeveloperTools".
- Whole smoke run `FR872s-21-cut-walk-shared-deviceid.log`: **PASSED 54/54**. The planted other program's `deviceid` is gone (`removedUnderRealHome` names it; `ls` shows the folder empty).
- The trigger is real: the fixer's first run after a restart recorded `walk: {'complete': False}` (`FR872f-7-good-control.log`).

**What a fix must do.**
- Take a walk-found file as new only when the before-walk was complete, or at least reached its folder (`parent in before["dirs"]`).
- Remove nothing found by the walk without that proof.
- Add a test with a cut-short first walk and a pre-existing file past the cut.

### C-2, Critical by the brief's definition, low likelihood; built as ruled (developer code). A file another process writes under the real home while the control's child lives is removed.

**What is wrong.** The ruling's own criterion ("absent from its fresh listing and appeared during its child's life") cannot tell its child's writes from anyone else's. Any file with one of the three names, anywhere 6 levels deep under `~/Library/Caches`, `~/Library/Application Support` or `~/.cache`, that is created in that window (about 0.02 to 3 s) is deleted, along with its folder.

**Evidence.** Probe case B (`FR872s-10`): `~/Library/Application Support/OtherApp/deviceid`, written right after the child started, was removed with its folder. All checks PASS, and it is reported as "control wrote real ~/Library/Application Support/OtherApp".

**What a fix would have to do.** Under the real home, remove only inside a `…/Microsoft/DeveloperTools/.onnxruntime` folder the child made, plus the folders it made. Never remove a `deviceid` outside an `.onnxruntime` folder, or any match elsewhere: report those instead. See question 2.

### I-1, Important (developer code). The same cut-short walk makes a blind run green.

**What is wrong.** Pre-existing files that look new fill `info["realPlaces"]`, so `saw` is true even when the control's child wrote nothing anywhere.

**Evidence.**
- Probe A2 (`FR872s-10`): the child writes nothing, and "wrote files on this system" PASSES.
- Whole run `FR872s-25-cut-walk-blind-unlisted.log`: the control's child loads nothing and writes nothing, and the program (planted) writes `~/Library/Application Support/Elsewhere/.onnxruntime/deviceid` under the stand-in home. Result: **PASSED 54/54**. The line claims "control wrote real /tmp/.ses, …", which are files that were there since October and earlier test runs.

**What a fix would have to do.** The same as C-1: `saw` and `revealed["real"]` must come only from proven new files.

### I-2, Important (developer code and tests). The watchdog's first line can be switched off by the parent's signal state.

**What is wrong.** An ignored or blocked SIGALRM is inherited through `exec`, and `subprocess` resets only SIGPIPE and SIGXFSZ. Then the `setitimer` does nothing. The second line, the `Timer`, needs the interpreter lock, so a child that holds the lock outlives the 3-second bound.

**Evidence.** `FR872s-11-control-probe-E.log`, `CONTROL_WATCHDOG` plus a lock-holding body, nobody killing it:
- default disposition: lived 2.5 s, exit -14;
- SIGALRM ignored by the parent: **lived 8.9 s**, exit 3.

**Effect.**
- In the real control the parent still kills at 5 s, unless the parent itself is stalled, and the run goes red ("gone within 3 s" fails). So no report leaves the machine through this.
- U3's `_bounded_child` behaves the same way.
- The warm-up has only the alarm, but it carries the switch.

**What a fix would have to do.** Run `signal.signal(SIGALRM, SIG_DFL)` and `signal.pthread_sigmask(SIG_UNBLOCK, {SIGALRM})` before the `setitimer`, in both watchdogs. Add a test that starts the child with SIGALRM ignored.

### I-3, Important (tests). Several guards of the fix round have no test.

Each is proven only by a one-off planted smoke run of the fixer's, which is not repeatable. Mutations not caught by `tests/test_no_telemetry.py` (`FR872s-43` to `-54`):
- **s8**: the W1 warm-up check removed;
- **s6**: the revealed-place look removed from `check_telemetry_files`;
- **s7**: the self-check without proxy variables;
- **s15**: the self-check's network check removed;
- **s10**: `watched >= TELEMETRY_QUIET_S` removed;
- **s4**: "absent from the fresh listing" removed from the removal guard. Probe G under s4 (`FR872s-13`) shows that this mutation deletes a pre-existing changed `state.json` and the pre-existing `.onnxruntime` folder, and still nothing fails;
- **s13**: the `before["complete"]` guard on folder removal removed.

**What a fix would have to do.** Unit tests on these pieces. That may need a small split of `main()`, for example a `self_check_env()`, or a function that takes the watched seconds.

### M-1, Minor (developer code). The sentinel does not record every request.

It maps only CONNECT, GET, HEAD and POST. A PUT or OPTIONS through the proxy gets 501, and a garbled or TLS request gets 400. Neither is logged.

**Evidence.**
- Probe F (`FR872s-10`): records are only the CONNECT and the POST of six attempts.
- Whole run `FR872s-28-put-run2.log`: a planted PUT through run 2's proxy, and **PASSED 54/54**.

The library uses CONNECT, so this is not a path for the known report.

**Fix.** Record in `parse_request`/`handle_one_request` (any first line, any method) before refusing.

### M-2, Minor (developer code). The `telemetry:` line can claim writes the control did not make, and has no length bound.

After a cut-short walk it lists pre-existing files under `/tmp` as "control wrote real …" (`FR872s-21`, `-25`: the line runs to well over 400 characters with pytest leftovers). This goes away with the C-1 fix. A cap on the number of places in the line would help the CI summary.

### M-3, Minor (developer code). What the control's child leaves under the real home can stay behind silently.

- A file without one of the three names, and the folder holding it, stays, and nothing reports it (probe D: `ChildMade/events.tmp`).
- `notRemovedUnderRealHome` is information, never a failure.
- When the after-walk is cut short, the child's files past the cut are neither revealed nor removed.
- Through a symbolic link (the real `~/.cache` pointing outside the home), the child's own files are removed outside the home (probe C: the target's `Microsoft/…` is gone, `precious` is kept). They were its own, so this is acceptable, but it is not "under the real home" physically.

### M-4, Minor (tests). U3 has no warm-up.

A cold first `import onnxruntime` slower than 2.5 s turns U3 red. In file order U1 and U2 warm it first, so this happens only when U3 runs alone on a cold disk.

### M-5, Minor (developer tests). The node test checks `spawnSync(` line by line.

A `spawnSync` call spread over several lines, or a new `execFileSync` or `spawn`, would escape it.

### Notes, not defects

- Mutations s2 (the parent measures from the line), t1 (U3 measures from the line) and s14 (line wait 120 s) are equivalent while the watchdog works. The child cannot print after 2.5 s, so they cannot be caught and cannot do harm.
- M-1 (the run-1 take) is backed by run 1's whole-life check, which caught the plant under s11.

## 3. Planted faults (mend in place, inside the namespace, stand-in real home)

| Log `FR872s-…` | Planted | Result |
|---|---|---|
| 20 | nothing (good run) | PASSED 54/54. Walk complete. Warm-up `exit 0`, 167 ms, no file or request. Line above. |
| 21 | the first walk cut short, plus another program's shared `deviceid` | **PASSED 54/54, the file deleted** (C-1) |
| 25 | the first walk cut short, the control writes nothing, the program writes an unlisted `deviceid` | **PASSED 54/54, blind** (I-1) |
| 26 | `--self-check` writes `deviceid` in its HOME | FAILED 53/54, "self-check: none of …", 3 paths, `FILES FOUND (3)` |
| 27 | each `--one-job` writes `deviceid` in its HOME | FAILED 53/54, only "one-job: none of …" |
| 28 | PUT through run 2's proxy at +5 s | **PASSED 54/54** (M-1) |
| 55 | mutation s11, plus the review's `hf.co.planted.invalid` in run 1 | FAILED 52/53, run 1's whole-life check `['CONNECT hf.co.planted.invalid:443']` |

In every run `probes/hf` was unchanged, and no worker process was left, except run 21. There the driver's last look saw one `-m ao_worker.one_job` (state RN), and it was gone at my next `ps` a few seconds later. I cannot tell whether it was mine or the other agent's: the filter matches any such process.

## 4. Mutations (one at a time, each restored, `status --short` empty after each)

Smoke mutations ran with `tests/test_no_telemetry.py -k smoke` (9 tests). The others ran as shown.

| # | Mutation | Log | Caught? |
|---|---|---|---|
| s1 | the watchdog removed from the control's child | 40 | **caught**: 4 tests (order, both "gone by itself", late line) |
| s2 | the parent measures from the line again | 41 | not caught (equivalent while the watchdog works) |
| s3 | the listing before the child not compared | 42 | **caught**: case-4 test |
| s4 | the removal no longer checks "absent from the fresh listing" | 43 | **NOT caught**; probe G shows it deletes pre-existing data (`FR872s-13`) |
| s5 | "no file seen" no longer fails (`saw = True`) | 44 | **caught**: late-line and no-file tests |
| s6 | the program's check does not use the revealed places | 45 | **NOT caught** by a test (fixer's planted `FR872f-16` only) |
| s7 | the self-check without proxy variables | 46 | **NOT caught** by a test (`FR872f-19` only) |
| s8 | the warm-up's check removed | 47 | **NOT caught** by a test (`FR872f-53` only) |
| s9 | the warm-up started without the switch | 48 | **caught**: 2 tests (`failed == []`) |
| s10 | the watched-seconds check removed | 49 | **NOT caught** by a test (`FR872f-18` only) |
| s11 | a record in run 1 tolerated again (take not checked) | 50, 55 | not caught by a test; **caught** in the planted run by run 1's whole-life check |
| s12 | removal no longer limited to the real home | 51 | **caught**: "removes only what its own child wrote" |
| s13 | the folder removal ignores `before["complete"]` | 52 | **NOT caught** |
| s14 | `CONTROL_LINE_WAIT_S` = 120 | 53 | not caught (equivalent while the watchdog works) |
| s15 | the self-check's network check removed | 54 | **NOT caught** by a test |
| p1 | `child_env` setdefault instead of forcing | 56 | **caught**: `test_child_env_forces…[zero]`, `[false]` |
| p2 | `child_env` case-sensitive | 57 | **caught**: the same two |
| p10 | the review's pop in `__main__.main()` | 62 | **caught**: M-2's test, by assertion |
| t1 | U3 measures from the line | 58 | not caught (equivalent) |
| t2 | U3 without the watchdog | 59 | **caught**: `…[line-too-late]` |
| n1 | `capture()` without `env` | 6x-n1 | **caught**: node test 6 |
| n2 | `findPython()` without `env` | 6x-n2 | **caught**: node test 6 |

## 5. The Mac, by reasoning (no Mac here)

| Case on the Mac | The build run |
|---|---|
| The library obeys the switch, and when off writes under HOME/TMPDIR (as on Linux) | **green and right**: the control reveals the fresh places, and the program is checked there |
| Obeys the switch, and when off writes under `~/Library/…` or in the `confstr` temp or cache folders | **green and right** when the first walk is complete. With a cut-short first walk: still green, but other programs' named files under the home may be **deleted** (C-1) |
| Ignores the switch | **red**: the warm-up's files in its folder (W1), or "OTHER WRITES BEFORE THE CONTROL" at a listed place, or the program's files at a revealed or listed place (`FILES FOUND`, "nothing new or changed") |
| When off, writes nowhere the walk looks, or under other names | **red**: "the control saw NO FILE" |
| The same, with the first walk cut short and older named files past the cut | **green and blind** (I-1): the one case left |
| The control is slow (cold first scan of the dylib in spite of the warm-up, a loaded runner) | **red**: "NOT IN TIME". A false red, low likelihood |
| A send that bypasses the proxy (the switch ignored) | caught only through the files (as ruled in C). A request through the proxy by the program or the self-check is **red** |

## 6. False reds on a runner

- **An unreadable folder:** named in `walk.unreadable`, never a failure. On a Mac a TCC-protected folder under `~/Library/Application Support` is skipped. Likely, harmless.
- **The walk's budget:** not a failure in itself. Its real risk is C-1 and I-1, not red. On a Mac `~/Library/Caches` and the `confstr` cache folder can be large. Moderate likelihood on a cold runner.
- **A `deviceid` that already exists:** it is in both listings and unchanged, so no red. If the control changes it, it is revealed, and the program is then checked against it. Fine.
- **Another process writing `.ses`:** a GitHub runner has none. On a shared developer machine like this one (another agent's onnxruntime has written under `/tmp/.cache/…`), a write between the first listing and the control gives `OTHER WRITES BEFORE THE CONTROL (n)`, and a write during the program gives "nothing new or changed" with the path. Low on CI, real on shared machines.
- **A slow first load in spite of the warm-up:** `control NOT IN TIME (no line within 5 s …)` and "saw NO FILE". Low on Linux. Possible on a loaded Mac runner, because the watchdog starts after the interpreter's own start-up and the import has 2.5 s.
- **`confstr` names missing:** the fallback to 65537/65538 is used, and errors are caught. A folder that is not found is simply not walked. No red.
- **U3 alone on a cold disk:** the test fails (M-4).

## 7. What I could not check

- Anything on a Mac: whether the library obeys the switch there, where it writes, and how big the walk roots are.
- A cut-short walk caused by a real cold disk. I simulated it with a budget of 0 for the first walk, which goes through the code's own deadline path. The fixer's `FR872f-7` shows that the real thing happens.
- The control's removal under a real home: only with stand-in homes, never `/root`.
- PyInstaller's hooks (not installed here).
- The leftover `one_job` process seen once at the end of run 21: I could not attribute it.
- The whole worker suite (not run, as the brief says).
- **Clean-up:** removing my stand-in homes `FR872s-realhome-20`, `-26`, `-27`, `-28` and `-55` was refused by a permission check (`rm -r` with a variable path). I did not retry, so they are still in `<scratch>`, and I leave them to you. They are small folders the smoke runs made. `FR872s-realhome-21` and `-25` and `FR872s-control-work` are kept on purpose as evidence.

## 8. End state

- Worktree: HEAD a2a9905, branch `fr-872-telemetry-off`, `status --short` empty.
- Processes: `ps` at the end showed no process of mine; only another agent's `vitest run src/fr828-own-process.test.ts`.
- The real cache folder and `/tmp/.ses` were unchanged (table above).

Baselines:
- `test_no_telemetry.py`: 25 passed in 48.4 s (`FR872s-1`).
- `test_api.py`: 37 passed in 46.7 s (`FR872s-2`).
- `node --test scripts/build-sidecars.test.mjs`: 14 pass (`FR872s-3`).
- No test failed by a time-out.

## 9. Questions for the coordinator (my recommendation first)

1. **C-1 and I-1, the cut-short walk.** I recommend: a file found by the walk counts as new only when the first walk was complete, or reached its folder. Nothing found by the walk is removed or counted towards "the control saw a file" without that proof. When the first walk is incomplete, the run records it and relies on the fresh HOME and TMPDIR and the listed places. A test with a cut-short first walk and a pre-existing `deviceid` past the cut. The alternatives are (b) to fail the run whenever the first walk is incomplete, which is safer but can give false reds on a cold Mac, or (c) to raise the budget, which is not enough.
2. **C-2, removal during the window.** I recommend (b): under the real home, remove only inside an `.onnxruntime` folder the child made, plus the folders it made, and report everything else it saw without removing it. (a) is to accept as ruled. (c) is to remove nothing under a real home and only report.
3. **I-2, inherited SIGALRM.** I recommend resetting the disposition and unblocking SIGALRM before `setitimer` in the control, the warm-up and U3, with a test that starts the child with SIGALRM ignored.
4. **I-3, guards without tests.** I recommend unit tests for s4, s6, s7/s15, s8, s10 and s13, with only as much splitting of `main()` as the tests need.
5. **M-1, the sentinel.** I recommend recording every first line it receives, whatever the method or its form, before refusing (a few lines).
