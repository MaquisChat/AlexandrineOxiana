# FR-872 fixer's report: the review's findings mended

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-821`, branch `fr-872-telemetry-off`.
- At the start: HEAD 43a7b26, branch right, `status --short` empty (checked).
- At the end: HEAD **05186be**, five commits on 43a7b26, not pushed.

`<scratch>` means `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29/`. All my files there start with `FR872f-`:
- `FR872f-netns.py`: a copy of `FR872r-netns.py`.
- `FR872f-smoke.py`: a copy of the review's driver, plus three planted-fault hooks that act only when their variable is set: `FR872F_CONTROL_BODY`, `FR872F_REALHOME` and `FR872F_PLANT_BEFORE`.
- `FR872f-runsmoke.sh`: one smoke run inside the empty namespace.
- `FR872f-mutate.py`: a copy of the review's mutation tool.
- `FR872f-planted.py`: the review's probes, plus mode `sc`.
- The launchers `FR872f-worker`, `-worker-sc`, `-worker-file2` and `-worker-hf1b`.
- `FR872f-mut/`: the old and new texts of every mutation.

## Runs that could let the library try to send

None of mine could reach an outside host.
- Every pytest, smoke and mutation command ran with `ORT_DISABLE_TELEMETRY=1` at its front, inside `unshare -n /usr/bin/python3 -I <scratch>/FR872f-netns.py …`. Each log's first line reads "loopback up; outside unreachable".
- Two commands ran outside the namespace: the node test and the vitest of `worker-env.test.ts`. They start no Python that loads onnxruntime.
- The control's warm-up load (see I-1) carries the switch.

The real folders were unchanged, the same at the start and at the end:

| Path | Time |
|---|---|
| `/root/.cache/Microsoft/DeveloperTools/.onnxruntime/` | 2026-12-09 02:12:11.827618881 |
| `deviceid` in it | 2026-10-27 19:48:29 |
| `onnxruntime.db` in it | 2026-12-09 02:12:11.827618881 |
| `/tmp/.ses` | 2026-10-27 19:48:29 |

## Each ruled point

| Point | Status | Commit |
|---|---|---|
| M-3 / D: `child_env` | done | 43a81e8 |
| I-1: control bounds its own life | done (plus a warm-up load with the switch, see below) | 76725fa (smoke), fe8deec (U3) |
| I-2: fresh listing, remove only own | done; compared with the first listing, because the control now runs first | 76725fa |
| I-3 / A (1-4) | done | 76725fa |
| B: the self-check watched | done | 76725fa |
| C: no socket polling, README | done | 76725fa |
| M-1 | done (`networkTranscriptionWithoutModel` was `[]`) | a917f91 |
| M-2 | done | fe8deec |
| M-4 / E | done | 05186be |
| M-5 | done (docstring) | fe8deec |
| M-6 | done | 05186be |
| M-7 | done | 76725fa |
| M-8 | done (helpers' own HOME and TMPDIR; the control removes the folders it made) | 76725fa |
| M-9 | done (points 1 and 2 in 76725fa, point 3 in a917f91) | 76725fa, a917f91 |

### M-3 (43a81e8)

`ao_worker/jobs.py` `child_env` (+4): after the token pop, it drops every key whose upper case is `ORT_DISABLE_TELEMETRY` and sets `ORT_DISABLE_TELEMETRY="1"`. Nothing else in the function changed.

Tests in `tests/test_api.py`, which is where jobs.py's child-environment tests live:
- `test_child_env_forces_…` runs with the variable absent, `0` and `false`, in three letter cases. The allowlist is widened so that the other cases would reach the function.
- `test_child_tools_run_with_…` runs a real yt-dlp job whose tool dumps its environment, with `0` outside.

Results:
- **Red** (`FR872f-2`): 4 failed (`[] == [('ORT_DISABLE_TELEMETRY','1')]`, `('ort_disable_telemetry','0')`, `None == '1'`).
- **Green** (`FR872f-3`): test_api 37 passed.
- **Without the change** (`FR872f-4`): the forced line removed gives 4 failed; the drop loop removed gives 2 failed. Both restored True.

### I-1 (76725fa smoke, fe8deec U3)

**Smoke code.**
- `CONTROL_WATCHDOG` comes before `CONTROL_BODY` (`import onnxruntime`). It sets `signal.setitimer(ITIMER_REAL, 2.5)` and a daemon `threading.Timer(2.6, os._exit)`.
- The parent takes `t0` right before `Popen` and joins the line reader for at most `CONTROL_LINE_WAIT_S = 5`. It kills the child at once, and `livedMs` is measured from `t0`.
- Check "telemetry control: its child … printed its line within 5 s and was gone within 3 s of its start" fails when the line is late or `lived > 3`.

**Added beyond the ruling (please confirm).** My first good run after the machine restarted failed this check. The control's child died by its own alarm at 2.525 s (`FR872f-7`, exit -14) because the cold disk made the first `import onnxruntime` slower than 2.5 s. Warm, the import takes 0.1 s.

So before the control, the library is loaded once **with the switch** (`CONTROL_WARM_UP`). That load has its own fresh folders, an 8 s alarm and a 30 s time-out. It is not counted in the bound. With the switch on it writes and sends nothing. On a Mac whose library ignored the switch, its files would show up as "changed before the control" and fail the run.

**Tests in `tests/test_no_telemetry.py`** (stand-in children that load nothing):
- `…watchdog_before_it_loads_the_library` (order in the text).
- `…gone_by_itself_within_the_bound[sleeping|holding-the-interpreter-lock]`: never killed, gone within 3 s. The second variant runs a catastrophic regex in C that holds the interpreter lock, so only the alarm can end it.
- `…late_line_is_not_in_time_and_fails`: the review's case 6. It now fails the check, and the line says `control NOT IN TIME`.

**U3.**
- `U3_WATCHDOG` (the same watchdog) runs before `U3_BODY`. `_bounded_child` waits at most 5 s for the line and measures from the start. U3 asserts the line came and `lived <= 3`.
- New `test_u3_control_child_ends_itself_within_the_bound[never-killed|line-too-late]` uses stand-ins that load nothing.

**Proofs.**
- Red: the smoke-control tests failed first with missing functions (`FR872f-5`).
- The old U3 with a planted 4 s slow import **passed** (`FR872f-26`, 1 passed in 5.3 s).
- The new U3 with the same plant **fails**: "did not load onnxruntime within 5 s" (`FR872f-28`).
- Mutations, each restored:

| Mutation | Log | Result |
|---|---|---|
| `setitimer` removed | `FR872f-20-mut-i1a` | 2 failed: the order test and the lock-holding test |
| both watchdog lines removed | `FR872f-20-mut-i1b` | 3 failed |
| U3 watchdog removed | `FR872f-31` | 2 failed |

- Planted smoke run, case 6 (`FR872f-10`): exit 1, FAILED 50/52 (lived 2524 ms, no line, exit -14). The line reads `control NOT IN TIME (no line within 5 s, onnxruntime not loaded); the control saw NO FILE: …`.

### I-2 (76725fa)

- Right before the child, `fresh = real_listing()`, and `changedBeforeControl = listing_differences(first, fresh)`, where `first` is the listing taken when the smoke test starts. The control now runs FIRST (I-3.1), so no listing "when the workers ended" exists before it. The first listing is its counterpart.
- Any difference fails the check "the watched places unchanged between the start and the control". The paths are shown, and none of them is removed.
- Removal under the real home only. A path is removed only when it:
  - appeared during the child's life (new against the listing and walk taken right before it), and
  - is absent from `fresh` and from the walk before, and
  - is not in `changedBeforeControl`.
- Folders the child made are removed once empty: the listed places' ancestors that did not exist before (so `~/.cache` and `~/Library/Caches` too, M-8 point 2), and, after a complete walk, any folder under a walked place that the walk before had not seen.

Proofs:
- Tests: case 4 (`…removes_nothing_when_something_else_wrote_before_it`), `…removes_only_what_its_own_child_wrote` (keeps a changed file that existed and a file outside the real home; removes `~/.cache` and `Application Support/Other`), and `…folders_it_made_above_a_listed_place_even_after_a_cut_short_walk`.
- Planted smoke run, case 4 (`FR872f-12`, stand-in real home): exit 1, FAILED 51/52. The other process's `deviceid` was still there afterwards with its text, and `removedUnderRealHome: []`.
- Mutations:

| Mutation | Log | Result |
|---|---|---|
| `changedBeforeControl = []` | `FR872f-20-mut-i2` | 1 failed |
| the removal guard reduced to "under the real home" | `FR872f-20-mut-i2b` | 1 failed |
| the ancestor removal dropped | `FR872f-20-mut-m8b` | at first **not caught**, because the walk's own rule removed `.cache` too |
| the same, with the new cut-short-walk test | `FR872f-21` | 1 failed |

### I-3 with question A (76725fa)

1. The control runs first in `main()`, before the self-check and the workers.
2. The widened look:
   - `control_roots()` walks the real home's `Library/Caches`, `Library/Application Support` and `.cache`, then `$TMPDIR`, `tempfile.gettempdir()`, on macOS `confstr` `CS_DARWIN_USER_TEMP_DIR` and `CS_DARWIN_USER_CACHE_DIR`, and `/tmp`, de-duplicated by real path.
   - `named_files()` walks by name before and after the child: depth 6, 5 s budget per walk, unreadable folders named, completeness recorded, the control's own folder skipped.
   - New or changed files with the three names are "real places". Warm, it took 0.3 to 1.7 s here. Under a cold disk right after the restart it hit its budget (recorded as `complete: False`).
3. The control reveals places, and the program's file checks look at them. Relative places under the fresh HOME and TMPDIR are stored in `res.revealed`; `check_telemetry_files(res, label, home, tmp)` looks there by exact relative path, as well as anywhere by name. Real places are added to the program's real listing, which is taken after the control and compared at the end.
4. The check "onnxruntime without the switch wrote files on this system (else the file checks prove nothing here)" fails when the line did not come or no file was seen. Its detail lists what was looked at. Without the flag, the three control checks do not exist (49 checks instead of 53).

Proofs:
- Planted smoke run, case 5 (`FR872f-11`): exit 1, FAILED 51/52. The line reads `the control saw NO FILE: the file checks prove nothing on this system`.
- I-3.3, planted `deviceid` in run 2's HOME plus SM3 (the name search pointed at `home/Library`) (`FR872f-15`): still FAILED, caught at the revealed place.
- The same with the revealed-place look removed (`FR872f-16`): **PASSED 52/52**, blind. Restored True.
- Mutation `saw = True` (`FR872f-20-mut-i34`): 2 failed.

### Question B (76725fa)

The self-check runs with all six proxy variables at its own sentinel and `NO_PROXY` empty. Check "self-check: no network request during its whole life".

| Run | What | Result |
|---|---|---|
| `FR872f-13` | the launcher makes one request in `--self-check` mode | exit 1, `FAIL … ['CONNECT planted.invalid:443']` |
| `FR872f-19` | the same with the proxy lines removed | PASSED 52/52 |

### Question C (76725fa)

README, two sentences, as ruled: no socket polling. The files are the fingerprint of the reporting having started, and "no such file with the switch" proves it never started once the control has shown the library writes them. The network checks are the second line and, outside Linux, see only requests through the proxy variables.

### M-1 (a917f91)

- **Printed first** (`FR872f-1`, a normal run at 43a7b26): `networkTranscriptionWithoutModel = []`. So I removed `is_model_download`, the `expect=` use, and the `expected` set in `Sentinel`, which nothing used any more.
- Run 1's take is now the check "no network request while transcribing with no model on disk (nothing downloaded)".
- The whole-life check's name lost "(beyond what a check expects)", and the docstrings and README say no request is expected.

| Run | What | Result |
|---|---|---|
| `FR872f-24` | planted `hf.co.planted.invalid` (hf1b), before the change | **PASSED 52/52** (the record was marked expected) |
| `FR872f-25` | the same plant, after the change | exit 1, FAILED 51/53: the new check and run 1's whole-life check |

### M-2 (fe8deec)

`test_u2_long_lived_worker_with_the_real_voice_filter_writes_no_file`:
- `python -m ao_worker` with the token on stdin and port 0, fresh HOME, XDG_CACHE_HOME and TMPDIR, proxies at the listener.
- The fake speech model plus the installed real `vad.py`, the same composition as U2 one-job.
- One `audio.transcribe` through HTTP with a proxy-free opener.

It asserts the job is done, the mark reads `onnxruntime…`, no file exists, the worker is alive, and no connection was made.
- Green `FR872f-29`.
- The review's p10 (variable popped in `__main__.main()`, `FR872f-30`, inside the namespace, U4 deselected) **fails** it: "onnxruntime wrote its telemetry files in the long-lived worker" (5 paths). 1 failed, 22 passed, restored True.

### M-4 / E (05186be)

- `build-sidecars.mjs`: `childEnv(env = process.env)` drops every case of the name and sets `ORT_DISABLE_TELEMETRY: "1"`. It is passed by `run()` (pip, venv, PyInstaller, the manifest, the smoke test), `capture()` and `findPython()`.
- Node test: `childEnv` with `0`/`false` in three cases gives exactly one entry `"1"`, and every `spawnSync(` line in the script passes `env: childEnv()`.
- Python test `test_smoke_program_and_control_environments_do_not_inherit_the_build_s_switch` sets the switch in the smoke test's own environment (upper and lower case). `clean_env()` (the program) and `control_env()` (the control) still hold none.
- The node test was red first with the missing export (`FR872f-33`).
- Mutations:

| Mutation | Log | Result |
|---|---|---|
| `run()` without `env` | `FR872f-35-mut-m4a` | 1 fail |
| `childEnv` keeping the outside value | `FR872f-35-mut-m4b` | 1 fail |
| `control_env` built on `os.environ` | `FR872f-37` | 1 failed |

### M-5 (fe8deec)

U5's order test has a docstring saying it reads top-level statements only and does not see a nested import or an `importlib` call. It also says that the behaviour tests (U1, U2) catch these.

### M-6 (05186be)

`smokeSteps({py, bundle, exe, triple, opts})` returns the manifest check and the smoke command with `smokeExtraArgs(opts)`. `main()` runs `for (const [exe, args] of smokeSteps(…)) run(exe, args);`. The local `exe` in `main()` was renamed `worker` so that it does not shadow the loop variable.

The node test checks the steps, the flag's pass-through, and that `main()`'s body runs exactly those steps and names no `smoke_test.py` itself. Mutations, each giving 1 fail:
- `smokeSteps` without `smokeExtraArgs` (`FR872f-35-mut-n6a`);
- `main()` passing `telemetryControl: false` (`FR872f-35-mut-n6b`).

### M-7 (76725fa)

`watched` is the whole seconds from the submit of run 2's first transcription to the look. It goes into the check's detail ("watched N s since its first transcription was submitted, worker alive") and into the line as `no request in N s watched (at least 25)`, or `… TOO SHORT`. The check fails when `watched < TELEMETRY_QUIET_S`.

| Run | What | Result |
|---|---|---|
| `FR872f-17` | wait removed, bound 60 | `FAIL … 'watchedS': 46`, line `… (at least 60) TOO SHORT` |
| `FR872f-18` | the same, with the `watched >=` term taken out | PASSED 52/52 |

### M-8 (76725fa)

The one-job helpers get `root/one-job-home` and `root/one-job-tmp`, a few lines, so the label did not need to change. Planted `deviceid` in run 2's worker HOME (`FR872f-14`): "one-job: none of …" **PASS**, "run 2: none of …" **FAIL** with the three paths. The review's `FR872r-10` had reported it under both. The second point (folders the control made) is under I-2.

### M-9 (76725fa, a917f91)

README changes:
- "as the first statement of two files" became "before any other import in two files".
- "(the Linux library through `HTTPS_PROXY` when set; what the Mac library obeys is not known)".
- "no record is thrown away: any request during a worker's whole life fails the run (the worker never downloads a speech model by itself: a missing model is `TOOL_NOT_INSTALLED`)".

Also:
- One clause added in the README: the worker puts the switch into every tool's environment (`jobs.child_env()`).
- The README's test paragraph now mentions the long-lived worker test and the control's watchdog.
- The smoke test's module docstring was rewritten to match.

## The new `telemetry:` line (good run here, `FR872f-43`, final code, with `--telemetry-control`)

```
telemetry: no file, no request in 48 s watched (at least 25); control wrote fresh home/.cache/Microsoft/DeveloperTools/.onnxruntime, fresh tmp/.ses (lived 158 ms)
```

Without the flag (`FR872f-44`): `telemetry: no file, no request in 46 s watched (at least 25); control not run`.

The workflows' `grep -ho 'telemetry: [^"]*'` still matches exactly one line per report; checked on four reports. The line holds no double quote.

## What a Mac run will show

- **Green:** `control wrote <places>` names where the Mac library writes: fresh home/…, fresh tmp/…, or `real ~/Library/…` and the like, found by the walk. The program is then checked at those exact places.
- **Red:**
  - the control saw no file or could not load onnxruntime (`the control saw NO FILE: the file checks prove nothing on this system`);
  - it was not in time (`control NOT IN TIME`);
  - a listed place changed before it (`OTHER WRITES BEFORE THE CONTROL`): on a Mac this also happens if the warm-up load (switch on) wrote there, meaning the switch is ignored;
  - any program file is at a revealed or listed place (`FILES FOUND (n)`);
  - any request in the workers' or the self-check's lives, or fewer than 25 s watched (`TOO SHORT`).
- **Still blind:** a Mac library that ignores the switch, writes nothing anywhere the walk looks (depth 6 under those roots), and sends without the proxy variables. The control would then see no file and the run would be red.

## Results of every run

| Log `FR872f-…` | What | Result |
|---|---|---|
| 1 | smoke at 43a7b26 (baseline, M-1 print) | PASSED 47/47, 67 s; `networkTranscriptionWithoutModel = []` |
| 2 / 3 / 4 | M-3 red / test_api green / two mutations | 4 failed / 37 passed, 26 s / 4 and 2 failed, restored |
| 5 / 6 / 8 / 22 | smoke-control tests red / green / green after the warm-up / green with the 8th test | errors / 7 passed 11 s / 7 passed 10 s / 8 passed 10 s |
| 7 | smoke, first good run after the restart | FAILED 50/52 (cold first import > 2.5 s, walk cut short), 164 s; led to the warm-up |
| 9 | smoke good, with the control | PASSED 52/52, 81 s |
| 10 / 11 / 12 / 13 | planted case 6 / case 5 / case 4 / self-check request | FAILED 50/52 / 51/52 / 51/52 / 51/52 |
| 14 / 15 / 16 | file2 / file2+SM3 / file2+SM3 without the revealed look | FAILED 51/52 / FAILED 51/52 / PASSED 52/52 |
| 17 / 18 | M-7 plant / without the check | FAILED 51/52 / PASSED 52/52 |
| 19 | self-check request, proxies taken out | PASSED 52/52 |
| 20 (i1a, i1b, i2, i2b, i34, m8b), 21 | control mutations | 2, 3, 1, 1, 2, 0 failed; m8b 1 failed with the new test |
| 23 | test_no_telemetry after commit 2 | 21 passed, 38 s |
| 24 / 25 | hf1b before / after M-1 | PASSED 52/52 / FAILED 51/53 |
| 26 / 27 / 28 | old U3 with slow import / new U3 / new U3 with slow import | 1 passed / 3 passed / 1 failed |
| 29 / 30 / 31 | M-2 green / p10 / U3 watchdog removed | 1 passed / 1 failed 22 passed / 2 failed |
| 32 | test_no_telemetry after commit 4 | 24 passed, 44 s |
| 33 / 34 / 35 | node red / green / four mutations | import error / 14 pass / 1 fail each |
| 36 / 37 | M-4 Python test / control env mutation | 1 passed / 1 failed |
| **40** | **final**: test_no_telemetry, test_one_job, test_packaging_entry, test_api | **128 passed, 88 s** |
| **41** | **final**: `node --test scripts/build-sidecars.test.mjs` (from the worktree root) | **14 pass, 0 fail** |
| **42** | **final**: `vitest run src/worker-env.test.ts` (packages/library) | **5 passed, 2.5 s** |
| **43 / 44** | **final** smoke with / without `--telemetry-control` | **PASSED 53/53, 79 s / PASSED 49/49, 77 s** |

Notes on the runs:
- No test failed by a time-out, and nothing was rerun for one.
- Every smoke run stayed under three minutes, and `probes/hf` was unchanged in each.
- "processes of this worktree's worker left: []" in each smoke run.
- The worker's whole suite was not run (the coordinator runs it).

## Outside the bounds, and what I am unsure of

- **Test location.** The brief says to run `node --test scripts/build-sidecars.test.mjs` from `apps/desktop`, but the file is at the worktree root's `scripts/`. I ran it from the root.
- **The warm-up load (I-1) is my addition.** Without it, a cold first import here broke the 3 s bound. On a cold Mac runner, a first load of a not-yet-scanned library could break it again; the warm-up absorbs that, bounded at 8 s with the switch on.
- **The walk's 5 s budget.** It held here once warm (0.3 to 1.7 s for `/tmp` with about 125 000 entries). On a cold disk it was cut short. That is recorded (`walk.complete`) but is not a failure in itself. Only "no file seen" fails.
- **Noise on a shared machine.**
  - The walk covers `/tmp` and the real `~/.cache`. Another agent's onnxruntime without the switch writing there during the control's ~0.2 s would be listed as "control wrote real …". Such files are never removed, because they are outside the real home, or under it but present before.
  - A change to the real `~/.cache/…/.onnxruntime` between the start and the control fails the run, as ruled.
  - CI runners have no such neighbours.
- **Removal under a real home** ran only against stand-in homes (tests and `FR872f-12`), never for real.
- **The I-2 baseline is the first listing, not one taken "when the workers ended",** because the control now runs before any worker.
- **Why the review's M-8 m8b mutation was not caught first:** the walk-based removal covers the same folder. The new test with a cut-short walk catches it.
- **Mac behaviour.** Whether the Mac library obeys the switch, where it writes, whether `confstr` names are available in that Python (I fall back to the numeric constants 65537 and 65538), and whether walking `~/Library/Application Support` meets privacy refusals (they are named as unreadable): only the Mac run shows these.

## End state

No process of mine is left. `ps` at the end showed only another agent's `vitest run src/fr828-own-process.test.ts`, whose parent is `S2-fix-mutate.py`.

I removed only my own `FR872f-newblock.py` and the stand-in home `FR872f-realhome`, file by file and folder by folder, by exact name.

`git status --short`: empty.

```
05186be build-sidecars: every program the build starts runs with onnxruntime's usage reporting off
fe8deec media worker tests: the telemetry control ends itself in time; the long-lived worker writes nothing
a917f91 media worker smoke test: no request is expected during a worker's life, not even a model download
76725fa media worker smoke test: the telemetry control runs first, bounds its own life and fails a blind run
43a81e8 media worker: every tool the worker starts runs with onnxruntime's usage reporting off
43a7b26 Merge the one-job helper's second fix round (r29-s1-one-job b6bbe88) into the telemetry mend
b6bbe88 media worker smoke test: one-job kills assert the recognition had begun; an accepted frame without pid fails
ff3cf31 media worker tests: the one-job helper's guards around its last frame, and the 70 side without chance
744cc0d media worker: the one-job helper ends with 70 when its first frame cannot be written
4fb390a media worker: the one-job helper ends within a second of its life line's end, even inside an unread last frame
```

## W1: the warm-up load proves what it shows (commit a2a9905)

At the start: HEAD 05186be, `status --short` empty (checked).

**Lines changed.**
- `packaging/smoke_test.py` (+12 −3):
  - In `telemetry_control`, the warm-up's run is timed. `info["warmUp"]` records `ended` (`exit N`, `signal N`, or "killed at the 30 s time-out"), `ms`, `files` (`telemetry_files(warm)`, relative to its folder) and `requests` (`sentinel.take()` right after it, so the control child's own records stay separate).
  - In `control_checks`, a new check "telemetry control: the first load WITH the switch wrote no file and made no request". It fails on any file or record and shows the whole `warmUp` dict. How the warm-up ended does not fail it by itself.
  - The 8 s bound and the order (warm-up, then the listing right before the child, then the child) are unchanged.
- `README.md` (+3 −1): one sentence in the control's paragraph saying the warm-up exists, why, and that it must leave no file and make no request, so it also shows the switch at work in the build's own Python.

**Runs** (all inside the empty network namespace, with `ORT_DISABLE_TELEMETRY=1` on the command):

| Log `FR872f-…` | What | Result |
|---|---|---|
| 50 | smoke-control tests | 9 passed, 10.8 s |
| 51 | good run | PASSED 54/54, 71 s; the new check passes with `{'ended': 'exit 0', 'ms': 133, 'files': [], 'requests': []}`; `probes/hf` unchanged; no worker left |
| 52 | planted: the warm-up started WITHOUT the switch | exit 1, FAILED 53/54; the check fails with `files: ['.cache/Microsoft', '.cache/Microsoft/DeveloperTools/.onnxruntime', '…/deviceid', '…/onnxruntime.db', '.ses']`, `ended: exit 0`, 146 ms; restored True |
| 53 | the same plant with the check taken out | PASSED 53/53; restored True |

The good run's line, unchanged in form (the workflows' grep matches it):
```
telemetry: no file, no request in 42 s watched (at least 25); control wrote fresh home/.cache/Microsoft/DeveloperTools/.onnxruntime, fresh tmp/.ses (lived 128 ms)
```

**Unsure.**
- The `telemetry:` line does not name a failing warm-up. Only the check and its detail do, as ruled ("unchanged in form").
- A warm-up that ignored the switch on a Mac and wrote outside its folder would show as "OTHER WRITES BEFORE THE CONTROL" only if it wrote at a listed place. Elsewhere, only this new check catches it, and only for files inside its own folder.

**End state.** The real `/root/.cache/Microsoft/DeveloperTools/.onnxruntime` (`onnxruntime.db` 02:12:11, `deviceid` 27 Oct) and `/tmp/.ses` (27 Oct) are unchanged. No process of mine is left.

`git status --short`: empty.
```
a2a9905 media worker smoke test: the control's first load with the switch must write and send nothing
05186be build-sidecars: every program the build starts runs with onnxruntime's usage reporting off
fe8deec media worker tests: the telemetry control ends itself in time; the long-lived worker writes nothing
```
