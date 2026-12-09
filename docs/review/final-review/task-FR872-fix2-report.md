# FR-872 second fix: report

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-821`, branch `fr-872-telemetry-off`.
- At the start: HEAD a2a9905, `status --short` empty (checked).
- At the end: HEAD e052b7d, `status --short` empty. Nothing pushed, no stash.

`<S>` means `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29`. All my files there start with `FR872g-`.

## How every run was kept safe

- Every Python run had `ORT_DISABLE_TELEMETRY=1` at its front.
- Every test run, mutation, probe and smoke run ran inside `unshare -n /usr/bin/python3 -I <S>/FR872g-netns.py …` (a copy of `FR872r-netns.py`). Each log's first line reads "loopback up; outside unreachable". The one exception is `tests/test_one_job.py`, which ran with the switch only, as the brief says.
- The node test ran outside the namespace. It starts no Python.
- Nothing ran against `/root`. Every smoke run used a stand-in real home (`FR872F_REALHOME`, under `<S>/FR872g-realhome-N`).

Real folders, start and end (`FR872g-times-start.txt`, `FR872g-times-end.txt`, diff: SAME, unchanged):

| Path | Time |
|---|---|
| `/root/.cache/Microsoft/DeveloperTools/.onnxruntime/` | 2026-12-09 02:12:11.827618881 |
| `deviceid` in it | 2026-10-27 19:48:29 |
| `onnxruntime.db` in it | 2026-12-09 02:12:11.827618881 |
| `/tmp/.ses` | 2026-10-27 19:48:29 |

## Commits

| Commit | Rulings | smoke_test.py | test_no_telemetry.py | README |
|---|---|---|---|---|
| a58b27e | N, V | +34 −43 | +84 −15 | +4 −1 |
| 4ac82ed | G | +9 −3 | +38 | |
| e052b7d | S, L, U, T | +61 −26 | +132 −1 | |

Over a2a9905..HEAD (numstat): smoke_test.py +104 −72, test_no_telemetry.py +253 −15, README +4 −1.

The third commit was amended once, before anything else was built on it. The amendment is a one-line change to the N test: it reads the check's detail as `(detail or {}).get(...)`, so that mutation n3 fails it by an assertion and not by a TypeError. Strictly, that line belongs with ruling N's test in the first commit. I did not rewrite the first commit because that needs an interactive rebase.

## The rulings

| Ruling | State | What changed |
|---|---|---|
| N | **done** | The whole removal block in `telemetry_control` is gone: the loop that called `unlink`/`rmdir`, `made`, `ancestors`, `existed`, `kept`, `removedUnderRealHome` and `notRemovedUnderRealHome`. `info["leftOutside"]` holds every proven new or changed path outside the control's own folders. It goes into the detail of the "wrote files on this system" check (`leftOutsideOwnFolders`) and into one printed line, `telemetry control left outside its own folders: <paths>`, or `nothing` when the list is empty. Neither is a failure. The docstrings and the README paragraph say so. The README adds two sentences: on a system where the library does not obey HOME or TMPDIR, the control leaves its small files there, and they are reported and never deleted because `deviceid` is shared. |
| N, the program's checks | **done**, with one limit (below) | The checks themselves are unchanged. Planted runs A and B are below. |
| V | **done** | A walk-found file counts only when `before["complete"]` holds or `os.path.dirname(f) in before["dirs"]`, and `before["files"].get(f) != v`. Without that proof it goes into no list: not `realPlaces`, not `places`, not `leftOutside`, not the line. Only a count is kept, `walk.notCountedWithoutProof`. The listed places and the fresh HOME and TMPDIR count as before. `info["walk"]["firstComplete"]` records the first walk. A cut-short first walk shows in the check's detail and adds "control's first walk cut short (files it found count only in folders it had listed)" to the `telemetry:` line. A control asked for that proves no file still fails. |
| G | **done** | `ALARM_RESET` (`signal.signal(SIGALRM, SIG_DFL)` and `pthread_sigmask(SIG_UNBLOCK, {SIGALRM})`) comes before `setitimer`, inside the `hasattr(signal, 'setitimer')` guard. It is in `CONTROL_WATCHDOG` and in the warm-up, which is now `CONTROL_WARM_UP_WATCHDOG` plus `import onnxruntime` with `CONTROL_WARM_UP_S = 8`; the source the warm-up runs is the same as before. The same two lines are in U3's `U3_WATCHDOG`. |
| S | **done** | `Sentinel.H.handle()` peeks at the first 512 bytes (`MSG_PEEK`, handler `timeout = 2`). It records "METHOD target" when the first two words are printable ASCII, otherwise `unparsed <bytes repr>`, or `(connection, no bytes)`. Only then does it hand over to `BaseHTTPRequestHandler.handle()`, which refuses: 403 for CONNECT, GET, HEAD and POST, the server's own 501 for other methods, 400 for garbage, and a drop after 2 s for a TLS hello without a line end. `_refuse` no longer records anything itself. CONNECT and GET records keep their old form, for example `CONNECT mobile.events.data.microsoft.com:443`. |
| L | **done** | `TELEMETRY_LINE_PLACES = 6`. After six places the line adds "and N more". It stays one line and the good run's form is unchanged. Only proven places reach it (V). |
| U | **done** | U3 first runs `U3_WARM_UP` with the switch, in a `Fresh` folder of its own, bounded by `setitimer(8)` (with the reset) and `timeout=30`. |
| T | **done** | The split is small: `quiet_ok(quiet, alive, watched)` (run 2's quiet span) and `run_self_check(res, exe, telemetry)` (the self-check block moved out of `main()` unchanged; `main()` calls it). |

## Tests: first failure, and the proof with the guard taken out

Logs are `<S>/FR872g-<n>-<name>.log`. Every mutation used `FR872g-mutate.py`, printed "restored: True", and left `status --short` as it was. The mutation texts are in `<S>/FR872g-mut/`.

| Test | First failure (before the build) | Mutation, log | Fails by |
|---|---|---|---|
| `test_smoke_control_removes_nothing_its_child_left_outside_its_own_folders_and_reports_it` (N) | `…/realhome/.cache/…/.onnxruntime/deviceid was removed` (FR872g-2, -3) | n1 (removal put back): 20; n2 (no printed line): 21; n3 (no detail): 25 | assertion each time ("was removed"; `len(lines)` 0 == 1; set ⊄ set()) |
| `test_smoke_control_after_cut_short_walks_counts_the_listed_places_and_removes_nothing` (N, the old cut-short test rewritten) | `(dev / 'deviceid').exists()` False (FR872g-3) | n1: 20 | assertion |
| `test_smoke_control_does_not_count_an_older_file_beyond_a_cut_short_first_walk[writes-nothing, writes-its-fresh-home]` (V) | "a file or folder that was there before the control was changed or removed": the older `deviceid` was deleted (FR872g-3) | v1 (no proof rule): 23, the older `deviceid` is in `realPlaces`; v2 (no cut-short note): 24, "cut short" not in the line | assertion |
| `test_watchdog_alarm_cannot_be_switched_off_by_the_parent[control, warm-up, u3 × alarm-ignored, alarm-blocked]` (G) | lived 13.0 s (bound 3), 18.0 s (bound 8), 13.0 s (bound 3), all 6 (FR872g-5) | g1 control: 26; g2 warm-up: 27; g3 U3: 28 | assertion, 2 cases each |
| `test_smoke_sentinel_records_every_request_before_it_refuses_it` (S) | `'PUT http://fr872.invalid/put' in []` (FR872g-7) | s1 (record removed): 29 | assertion |
| `test_smoke_telemetry_line_names_at_most_six_places` (L) | 9 == 6 (FR872g-7) | l1 (no cap): 30 | assertion |
| `test_smoke_control_fails_when_its_first_load_with_the_switch_wrote_or_asked[a-file, a-request]` (T, s8) | guard already present: passed (FR872g-7) | s8: 34 | assertion, `[] == [the warm-up check]` |
| `test_smoke_program_check_looks_where_the_control_wrote` (T, s6; a revealed file behind a symlinked `.cache`, which the look by name does not follow) | passed (guard present) | s6: 31 | assertion |
| `test_smoke_self_check_is_watched_through_its_proxy_variables` (T, s7 and s15; a stand-in program that asks `http://fr872.invalid/` through its proxy variables) | passed | s7: 32; s15: 33 | assertion each |
| `test_smoke_quiet_check_needs_the_whole_watched_span[4 cases]` (T, s10) | passed | s10: 35 | assertion (24 s case) |

Green after each build: FR872g-4 (N/V, 11 smoke tests), FR872g-6 (33 passed), FR872g-8 (43 passed). U3 with its warm-up passed in FR872g-8 and FR872g-51.

## Every call in smoke_test.py that can remove a file or a folder

| Line | Call | What it can reach |
|---|---|---|
| 488 | `shutil.rmtree(base, ignore_errors=True)` in `telemetry_control` | `base` = `tempfile.mkdtemp(prefix="ao-worker-smoke-control-")` (line 415), which holds the control's fresh `home`, `tmp` and the warm-up's `warm`. rmtree does not follow symbolic links. |
| 1395 | `shutil.rmtree(sc_root, ignore_errors=True)` in `run_self_check` | `sc_root` = `tempfile.mkdtemp(prefix="ao-worker-smoke-selfcheck-")` (line 1379), which holds the self-check's `home` and `tmp`. |
| 1467 | `tempfile.TemporaryDirectory(prefix="ao-worker-smoke-")`, cleaned up at the end of the `with` block | The runs' root: fixtures, empty-bin, the empty models and tools folders, `tools/bin` (the symlinks are removed, not their targets), the workers' and one-job helpers' HOME and TMPDIR, out1, out2, one-job. |

There is no other `unlink`, `rmdir`, `os.remove`, `rmtree` or `rename` in the file (grep).

Calls that write over a file but remove nothing:
- `args.report.write_text`, at the `--report` path;
- `wave.open(dst, "wb")`, `img.save`, `pages[0].save` and `ffmpeg -y`, all inside the runs' own temporary folder.

Two further notes:
- `tempfile.mkdtemp(prefix="ao-smoke-gdl-")` (line 1444) is never removed. That is unchanged.
- `ensure_model()` calls huggingface's `download_model` into `--models-dir` only when the model is not on disk and downloads are allowed. That library may remove its own lock or partial files there. This is not smoke_test.py code, and it did not run here (`--no-model-download`).

## Ruling N: the two planted runs (stand-in real home with the library's files already in place)

I put the library's own files in place in `<S>/FR872g-realhome-41`:
- How: one bounded child, inside the namespace, without the switch, with HOME at that folder (`FR872g-36-preplace.log`).
- What it left: `.cache/Microsoft/DeveloperTools/.onnxruntime/` with `deviceid`, `onnxruntime.db`, `-wal` and `-shm`.
- Run B used an exact copy, `FR872g-realhome-44`.

- **Run A**, the program WITH the switch (`FR872g-worker`, `--telemetry-control`), log `FR872g-41-N-A-preplaced-switch-on.log`: **PASSED 54/54** in 89 s. The stand-in home was unchanged afterwards (stat listing diff empty).
- **Run B**, the program with the switch BROKEN, log `FR872g-44-N-B-preplaced-switch-broken.log`. The launcher `FR872g-worker-noswitch` imports onnxruntime without the switch before `entry.py`, with HOME at the stand-in real home, as a library that ignores HOME would behave. Result: **FAILED 47/54** in 87 s. Seven checks caught it:
  - **"nothing new or changed in the real user's folders …"**: it names the stand-in `.onnxruntime` folder and its `onnxruntime.db`, which the library changed from 4096 to 32768 bytes and merged its -wal/-shm into. This is the check for the pre-existing files. The existing `deviceid` was left unchanged, so it is not named.
  - "self-check: none of the … files": a `.ses` in its TMPDIR;
  - "run 1: none of the … files" and "run 2: none of the … files": `.ses` in TMPDIR;
  - "one-job: none of the … files": `.ses` in TMPDIR;
  - "no network request … in the 25 s after its first transcription (run 2)": 9 × `CONNECT mobile.events.data.microsoft.com:443`, refused by the sentinel inside the empty namespace;
  - "run 2: no network request … during the worker's whole life": the same 9 records.

The limit I measured: no check catches a `.ses` that appeared and went during the program's life.
- The real-place check compares two listings, one right before the program and one after it.
- The HOME/TMPDIR checks look once, after each run.
- So a `.ses` that comes and goes in between is seen by no file check. Only the network checks would see such a run.
- In run B the `.ses` files stayed, so it was caught.

As the ruling says, I built no new mechanism for this.

Run 43 (`FR872g-43-…`) is **not valid** for ruling N. By my mistake the launcher pointed at `FR872g-realhome-42` while the smoke watched `FR872g-realhome-43`. It still FAILED 48/54, on the TMPDIR `.ses` and network checks. It left `FR872g-realhome-42` changed by the library; that is a stand-in folder of mine.

Extra run 45 (`FR872g-45-cut-walk-older-deviceid.log`, driver `FR872g-smoke-cut.py`, a copy of `FR872s-smoke.py`):
- Setup: the control's first walk was cut at once, and another program's older `~/Library/Application Support/Microsoft/DeveloperTools/deviceid` was planted in the stand-in home.
- Result: **PASSED 54/54**. The file is still there with its content.
- `walk: {'complete': False, 'firstComplete': False, 'notCountedWithoutProof': 8}`.
- Line: `telemetry: no file, no request in 51 s watched (at least 25); control's first walk cut short (files it found count only in folders it had listed); control wrote fresh home/.cache/Microsoft/DeveloperTools/.onnxruntime, fresh tmp/.ses (lived 201 ms)`.

## The good run (end)

`FR872g-50-final-good-control.log`, the source worker, `--telemetry-control`, stand-in real home: **PASSED 54/54** in 84 s. `probes/hf` unchanged, no worker process left. The `telemetry control left outside its own folders: nothing` line is printed.

```
telemetry: no file, no request in 47 s watched (at least 25); control wrote fresh home/.cache/Microsoft/DeveloperTools/.onnxruntime, fresh tmp/.ses (lived 149 ms)
```

## Results at the end

| Run | Log | Result |
|---|---|---|
| `tests/test_no_telemetry.py` (namespace) | FR872g-51 | 43 passed in 73.9 s |
| `tests/test_one_job.py` (with the switch) | FR872g-52 | 59 passed in 17.0 s |
| `node --test scripts/build-sidecars.test.mjs` (worktree root) | FR872g-53 | 14 tests, 14 pass, 0 fail |
| Smoke good run with the control | FR872g-50 | PASSED 54/54, 84 s |

Baseline at the start: `test_no_telemetry.py` 25 passed in 43.6 s (FR872g-1). No test failed by a time-out. The whole worker suite was not run, as the brief says.

## What I am unsure of

- **The transient `.ses`**: see above. No file check catches it.
- **The sentinel's peek** looks at the first 512 bytes that have arrived.
  - A request line split over several writes could be recorded cut short, though it would still be recorded.
  - A connection that sends nothing is recorded as `(connection, no bytes)` (after 2 s if it stays open). That is a new possible red if anything connects to a sentinel without sending.
  - A request is now refused with the server's own 501 or 400 where it used to get them, and is recorded first.
- **Budget 0** in the tests relies on `time.monotonic()` moving past the deadline before the first folder (the walk compares with `>`). It held in every run. I did not change `>` to `>=`.
- **Unproven files** are kept only as a count (`notCountedWithoutProof`), never as paths, so that no unproven path is named anywhere.
- **The G test** uses `preexec_fn` to ignore or block SIGALRM in the child. Each case lasts about 3 s (8 s for the warm-up). The test adds about 40 s to the file.
- **C-2** (another process writing during the child's life) is now only reported as "left outside", never removed. Such a file still counts as the control's, through the listed places or the walk with proof.

## Scratch folder and processes

- I removed nothing in `<S>`.
- Left there, all mine: `FR872g-*` logs, reports, scripts and `FR872g-mut/`; the stand-in homes `FR872g-realhome-41`, `-42` (changed by run 43's library), `-43`, `-44` (changed by run B's library), `-45`, `-50`; and `FR872g-pretmp-41`.
- I did not change `probes`; `probes/hf` was unchanged in every smoke run.
- `ps` at the end showed no process of mine: no worker, pytest, unshare or FR872g process.

## git

```
status --short: (empty)
e052b7d FR-872: sentinel records every request, a bounded telemetry line, tests for the guards
4ac82ed FR-872: the watchdogs' alarm cannot be switched off by the parent
a58b27e FR-872: the smoke test's control removes nothing and counts only proven files
a2a9905 media worker smoke test: the control's first load with the switch must write and send nothing
05186be build-sidecars: every program the build starts runs with onnxruntime's usage reporting off
```
