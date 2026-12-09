# FR-872 adversarial review: onnxruntime's usage reporting switched off

**Verdict: READY WITH FIXES.** The product guard holds. I found no way, with the mend in place, for the library to write its files or try to send on a user's computer through any product path I could reach or read. The faults are in the smoke test (developer code) and the tests. The control can remove a file it did not create. The control has no time bound of its own. On a Mac the build's network checks and file checks can pass while blind.

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-821`, branch `fr-872-telemetry-off`. At the start: HEAD f783b97, `status --short` empty. At the end: the same (checked). I committed nothing. Every mutated file was restored byte for byte ("restored: True" in each log). I created no file in the worktree.

`<scratch>` means `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29/`. All my files there start with `FR872r-`. My scripts:
- `FR872r-netns.py`: a copy of the builder's script, renamed.
- `FR872r-prodpath.py` and `.sh`: the product path under strace.
- `FR872r-mutate.py`: one exact replacement, then the original bytes written back.
- `FR872r-mutpy.sh`, `FR872r-mutts.sh`: one mutation, then its test file.
- `FR872r-smoke.py`: the builder's driver, renamed.
- `FR872r-runsmoke.sh`: a smoke run inside the empty network namespace.
- `FR872r-planted.py` and the `FR872r-worker-*` launchers: the planted faults.
- `FR872r-control-probe.py`: the control with a stand-in real home.
- `FR872r-mut/`: the old and new texts of every mutation.

## Runs that let the library try to send

None. My only runs without the switch were these:
- the branch's own U1 to U3 (allowed);
- `FR872r-prod1`, where the switch came only from the product's own guard, inside an empty network namespace;
- the smoke runs' control (killed 1 to 5 ms after its import), always inside an empty network namespace.

Every pytest, smoke and driver command carried `ORT_DISABLE_TELEMETRY=1` in its own environment. Every Python mutation that weakens the switch ran inside an empty network namespace with U4 deselected. The real `/root/.cache/Microsoft/DeveloperTools/.onnxruntime` (last changed 02:12, before my first run) and `/tmp/.ses` (27 Oct) were unchanged at the end. `probes/hf` was unchanged in every smoke run.

## 1. The ruled points

| Point | As ruled? | Notes |
|---|---|---|
| R1 a, entry.py | yes | Forced assignment after `from __future__` and `import os`. `multiprocessing` and `sys` are now imported after it. One comment names FR-872. |
| R1 b, `ao_worker/__init__.py` | yes | `import os`, the comment, the assignment, right after the docstring. |
| R2 | yes | `withTelemetryOff` in `workerEnv()` and around the whole spawn environment, after `...opts.env`. Other letter cases are dropped. |
| U1 | yes | Three starting values. The files are checked, then the value inside the child, then no connection. |
| U2, self-check | yes | It also asserts that onnxruntime was imported and `silero-vad: loaded`. |
| U2, one-job | done differently; **the reason holds** | The fixture's `faster_whisper/vad.py` really is "everything is speech" with no onnxruntime, so the ruled test could not fail. The test combines the fake model with the installed real `vad.py`. A mark proves the real model was built through onnxruntime. It does run `python -m ao_worker.one_job`. |
| U3 | yes, but unsafe as built | The bound is only the test's kill: see I-1. |
| U4 | yes | The 20 s start after the voice filter is built, so more than 20 s after the import. The listener is where the library connects (builder's red run: `CONNECT mobile.events…`). |
| U5 | yes, within limits | Top-level statements only: see M-5. |
| U6 | yes | It checks the arm64 pin and the installed version. |
| S-a | yes | No `take()` result is thrown away unchecked, and every record stays for `unexpected()`. The "expected" test is too loose: see M-1. |
| S-b | yes | Counted from the submit of run 2's first transcription, which is before onnxruntime's import in that worker. The worker is asserted alive at the end. The 25 s are filled by the one-job checks (about 38 s): see M-7. |
| S-c | yes for Linux; partly blind on a Mac | See I-3. The self-check's fresh HOME and TMPDIR were not asked for, but are sound. |
| S-d | built, with two faults | See I-1 and I-2. |
| S-e | yes | The `grep … \|\| true` lines cannot fail a step. The smoke step's exit code is the gate. |
| R5 | yes, with small text faults | See M-9. |
| Text on screens | none added or changed | The changes are confined to README, docstrings, comments, the smoke test's output and test messages. |
| Workflows and build-sidecars.mjs | flag and summary line only | Plus a header comment and a small refactor (`smokeExtraArgs`) that keeps the two existing options. The constraints comment lines change the hash in desktop-macos.yml's cache key, which costs one cache miss and nothing else. |

## 2. Attack on the guard

**(1) Every entry into the worker's Python.** Each is covered by one of the two switches before any import of onnxruntime:
- the packaged program with no argument, `--one-job`, `--self-check`, `-m ocrmypdf` and `-m gallery_dl`: entry.py's first executable statements;
- `python -m ao_worker` and `python -m ao_worker.one_job`: the package `__init__` runs first.

Multiprocessing: there is no `set_start_method`, `get_context` or pool in ao_worker. A spawned child inherits the parent's environment, because `os.environ` assignment calls `putenv`. In the packaged program, a spawn child re-enters entry.py, whose top runs before `freeze_support()`.

Tools started with an environment from a list: `jobs.child_env()` **drops** the variable (M-3). In source runs the `python -m ocrmypdf` child therefore has no switch. ocrmypdf 17.14.1 does contain an onnxruntime user: `builtin_plugins/rapidocr_ocr.py:1659` and `:1463`. That plugin is used only with `--ocr-engine rapidocr`, which the worker never passes, and rapidocr is not installed. An OCR run with the worker's own arguments imported no onnxruntime (`FR872r-ocr/imp.log`, `-X importtime`). In the packaged program `ao-worker -m ocrmypdf` passes entry.py. So there is no reachable path today.

PyInstaller is **not installed** anywhere here, so I could not read its runtime hooks or pyinstaller-hooks-contrib's onnxruntime, faster_whisper and ctranslate2 hooks. The spec adds no runtime hook. I know of no runtime hook that imports onnxruntime. Any import by a runtime hook would happen inside the program's own process, before entry.py; for the checks this is the same as "the Mac library ignores the switch" (see the Mac table).

At build time the analysis's isolated subprocesses run without the switch (M-4). Whether a hook imports onnxruntime there is unknown. The spec's `collect_submodules("ocrmypdf")` imports `rapidocr_ocr`, but that module's top level imports no onnxruntime (read, lines 38-62).

**(2) Changes between the assignment and the import.**
- Python side: `__main__.main` copies `os.environ` only to read it. `tls_check` changes and restores only the two SSL variables. There is no `.env` reader. `child_env` is described above.
- TypeScript side: the only worker spawn in the repository is `startWorker` in `packages/library/src/worker-client.ts`. The CLI uses it through `startMediaWorker`. The Tauri shell starts only the service, and the e2e and launch-check scripts start no worker of their own. `opts.env` and other letter cases are overridden (mutations T1 to T3).
- Round 29 stage 2's engine (another branch) will add a `--one-job` spawn. It must use `workerEnv()` too. The Python guard covers it anyway.

**(3) Developer and build code outside the package.**

| Place | Can it import onnxruntime? |
|---|---|
| `packaging/smoke_test.py:892` `ensure_model`: `from faster_whisper.utils import download_model` | no: checked, `onnxruntime` not in `sys.modules` after it, nor after `import faster_whisper.vad` (onnxruntime is imported lazily at `vad.py:298`) |
| `packaging/smoke_test.py` control (`CONTROL_CHILD`) | yes, on purpose, without the switch (see I-1 and I-2) |
| `packaging/manifest.py`, `dists.py`, `licence_texts.py` | no: metadata only, no `import_module` |
| `packaging/entry.py:76-90` self-check | yes, after the switch |
| `scripts/live_check.py:61` | imports `ao_worker` first, so the switch is set |
| `tests/conftest.py:87,95` | imports `ao_worker`, so the pytest process has the switch; `test_transcribe.py:39` and `test_api.py:421` therefore run with it |
| `apps/desktop/scripts/build-sidecars.mjs:290` (PyInstaller), `:281` (pip), `:325-326` | no switch in their environment; PyInstaller's hooks could not be read here (M-4) |
| `tests/fixtures/device_media.py`, the fake-speech fixture | no onnxruntime |

**(4) The product path under strace, inside an empty network namespace** (`FR872r-prod1.log`, `FR872r-runs/prod1/strace.log`).

What I ran: `bash <scratch>/FR872r-prodpath.sh prod1`. That runs `env -i PATH LANG unshare -n python FR872r-netns.py nice timeout strace -f -tt -e trace=%network,mkdir,mkdirat,openat,rename,renameat2,unlink,unlinkat python -I FR872r-prodpath.py`.

The children's environment: fresh HOME, fresh TMPDIR, no XDG_CACHE_HOME, the real tiny model (`AO_MODELS_DIR`), `HF_HUB_OFFLINE=1`, no proxy variables and **no ORT_DISABLE_TELEMETRY**. The log prints "None" for both the driver and the children.

The runs:
1. `python packaging/entry.py`, the long-lived worker: token on stdin, `POST /jobs audio.transcribe`. The job was done in 2.8 s with the right text. The worker was kept alive 25 s after the submit.
2. `python -m ao_worker.one_job` with a 90 s clip: done, exit 0. It lived 46 s.

What strace saw:
- onnxruntime's library was loaded by both processes (pids 15393 and 15875).
- **Zero non-local socket calls.** There were 15 `socket(AF_INET, SOCK_STREAM)` calls. Every `connect` went to `127.0.0.1:45593` (the worker's own port) or to nscd's unix socket. There was no datagram socket and no DNS query.
- The 43 lines the filter kept are `sendto(…, NULL, 0)` calls on those connected loopback sockets, carrying the HTTP traffic.
- **No file** under the fresh HOME and TMPDIR, and no telemetry path in any file call.

## 3. Attack on the tests and the smoke test

### (1) tests/test_no_telemetry.py

- **U1, U2 and U4** assert what their names say. U3 proves that the library writes into the same fresh layout (XDG_CACHE_HOME and TMPDIR). The listener is where the library connects.
- U1 and U4 import `onnxruntime` **before** `ao_worker.transcribe`. They prove the order of the import, not the product's order. Code that clears the variable in `transcribe.py` is still caught, by U1's in-child value check and by U2 one-job (mutation p11). **No test goes through the long-lived worker** (`python -m ao_worker` or entry.py with no argument, then a job): see M-2.
- **U3 is not safe on a slow or paused machine** (I-1). `p.stdout.readline()` has no limit, and the kill comes from the test only. `ended <= 5` is measured from the line, not from the library's start, and it is checked only after the fact. Nothing inside the child bounds its life (`time.sleep(60)`). On Linux a late attempt would reach the test's listener, because the library obeys the proxy variables there. On a Mac nothing here says it would.
- **U2 one-job**: yes. It runs `python -m ao_worker.one_job`, with PYTHONPATH set to the composed package. The real `get_vad_model` writes the mark `onnxruntime.capi…`. It would fail if the real model were not built.

### (2) smoke_test.py as code

- **S-a**: every `take()` is either checked or followed by the whole-life check. Dropping a take's check is still caught (mutation SM1, `FR872r-15`: run 2's whole-life check FAILED with `CONNECT planted.invalid:443`). The hole is the expected-record test `is_model_download`: see M-1.
- **S-b**: counted from the right moment. The worker is asserted alive. In practice the one-job checks fill the time (M-7).
- **S-c**: on Linux the checks look exactly where the library writes. With HOME set and no XDG_CACHE_HOME, that is `$HOME/.cache/Microsoft/…` and `.ses` in TMPDIR, for the workers, the one-job helpers and the self-check. On a Mac, see I-3.

  The real-folder check can fail for reasons outside the program: another program's onnxruntime without the switch, on the same account, during the run (true on this machine). That is acceptable on a GitHub runner, which is a fresh machine with one job. On a developer's machine the failure names the path, and a rerun shows whether it was a neighbour.

  A wider look would cost little: a name-filtered walk of `~/Library/Caches`, `~/Library/Application Support`, `~/.cache` and the temp folders, keeping only files newer than the run's start, takes a few seconds on a runner.
- **S-d** (`FR872r-60-control-probe.log`: the real `telemetry_control` with a stand-in real home and a stand-in child that imports nothing):
  - Case 1: only what it wrote is removed, plus `Microsoft` and `DeveloperTools` when it made them. A `~/.cache` or `~/Library/Caches` it created would stay (minor).
  - Case 2: an existing `deviceid` it modified is kept, and only its new file is removed.
  - Case 3: a symbolic link to a folder outside is unlinked, not followed. The outside file survived.
  - **Case 4: a file and folder written by ANOTHER process after the "after the workers" listing and before the control were removed, and reported as "control wrote real ~/.cache/…" (I-2).**
  - Case 5: no file gives "the control saw no file", and the run passes.
  - **Case 6: a child that printed its line 4 s after its start was reported `killedAfterImportMs: 1`, `killedInTime: True` (I-1).**
- **S-e**: holds.

### (3) Planted faults, the mend in place, inside an empty network namespace

| Run (log `FR872r-…`) | Planted | Result |
|---|---|---|
| 10 | `deviceid` under run 2's HOME 5 s after the start | **exit 1**: FAIL "one-job: none of … files" and "run 2: none of … files", showing the three paths; `telemetry: FILES FOUND (3)` |
| 11 | one request 20 s after run 2's first transcription was done | **exit 1**: FAIL "no network request … in the 25 s after its first transcription" (`CONNECT planted.invalid:443`, worker alive) and run 2's whole-life check |
| 12 | a file touched at a stand-in real-home place (added to `real_places()`) | **exit 1**: FAIL "nothing new or changed in the real user's folders…", showing the path |
| 13 | `https://hf.co.planted.invalid/` 3 s into run 1 | exit 1, but only because the record came after the expect-take |
| **14** | the same request right after run 1's first job | **exit 0, PASSED 47/47**: marked "expected" (`networkTranscriptionWithoutModel: ['CONNECT hf.co.planted.invalid:443']`), M-1 |
| 10a | (my launcher's mistake: the worker's PATH has no `basename`, so nothing was planted) | exit 0; kept for the record |

### (4) The Mac question (reasoning only)

| Way it could still write or send | What the Mac build run does |
|---|---|
| The Mac library ignores the switch (or a runtime hook imports it before entry.py), writes to `~/Library/Caches/…/.onnxruntime`, `$HOME/.cache/…` or `.ses` in `$TMPDIR`, and obeys HTTPS_PROXY | **RED**: the file checks, and the 25 s and whole-life checks |
| The same, but it writes somewhere not listed (another folder name, `~/Library/Application Support/<other>`, `~/Library/Preferences`, the per-user temp folder from `confstr` when it differs from `$TMPDIR`) and obeys the proxy | **RED** through the network checks, as long as the 25 s window holds. The `telemetry:` line would not show where it wrote. |
| Ignores the switch, writes somewhere not listed, and sends with Apple's own HTTP stack, which ignores HTTPS_PROXY (the 1DS SDK has such a client on Apple systems; whether onnxruntime's Mac build uses it or its own curl is unknown) | **PASSES WHILE BLIND, and the report really leaves the runner.** The only hint is "the control saw no file" in the `telemetry:` line, which is not a failure. |
| The self-check (no proxy, no sentinel) lives past 9 s on a cold first start (Gatekeeper scanning every library) with the switch not obeyed | **Blind**: its network is not watched at all. Its files are caught only if they land in its fresh HOME or TMPDIR or a listed real place. |
| Obeys the switch | Green, and correct |
| The Intel set (onnxruntime 1.23.2) | Not covered by U6. Covered behaviourally only if an Intel run exists. |

**Question for the coordinator: when the control (S-d) sees no file on a system, should the run fail?** Options:
- (a) Pass with a note (as built).
- (b) Fail whenever `--telemetry-control` is given and the control saw no file or could not import onnxruntime, because the checks are then known to be blind there.
- (c) Fail only on macOS.

**I recommend (b)**, together with three changes:
1. Run the control FIRST, before the program.
2. Widen its look to every file named `deviceid`, `onnxruntime.db` or `.ses` that is new since its start under the real home's `Library/Caches`, `Library/Application Support`, `.cache`, the temp folders and `/tmp`.
3. Check the program at exactly the places the control revealed, plus the listed ones.

This one rule closes the "passes while blind" row and also catches the wrong-folder mutation SM3.

## 4. Mutations (one at a time, each file restored byte for byte)

Python mutations ran inside the empty network namespace, `tests/test_no_telemetry.py -k "not u4"`.

| # | Mutation | Log `FR872r-…` | Caught? (by which test, by assertion) |
|---|---|---|---|
| p1 | `__init__.py` assignment removed | 20 | **caught**: U1 ×3 and U2 one-job ("onnxruntime wrote its telemetry files…"), U5 ×2 |
| p2 | entry.py assignment removed | 21 | **caught**: U2 self-check ×2 (files), U5 ×2 |
| p3 | `__init__.py` → `setdefault` | 22 | **caught**: U1 zero and false (files), U5 ×2 |
| p4 | entry.py → `setdefault` | 23 | **caught**: U2 self-check zero (files), U5 ×2 |
| p5 | `__init__.py` value "0" | 24 | **caught**: U1 ×3, U2 one-job (files), U5 form ("must assign the string '1', not '0'") |
| p6 | entry.py value "0" | 25 | **caught**: U2 self-check ×2, U5 form |
| p7 | `import json` before the switch in `__init__.py` | 26 | **caught**: U5 order |
| p8 | `import multiprocessing` before the switch in entry.py | 27 | **caught**: U5 order |
| p9 | `try: import onnxruntime` before the switch in `__init__.py` | 28 | **caught by behaviour** (U1 ×3, U2 one-job: files); **U5 blind** (M-5) |
| p10 | `os.environ.pop(…)` at the start of `__main__.main()` (the long-lived worker only) | 29 | **NOT caught** (12 passed; M-2) |
| p11 | `os.environ.pop(…)` at the top of `transcribe.py` | 30 | **caught**: U1 ×3 ("inside the child the variable is not '1'"), U2 one-job (files) |
| T1 | `workerEnv()` returns `out` unwrapped | 40 | **caught**: the FR-872 `workerEnv` test ("expected undefined to be '1'"), two key-list tests |
| T2 | the spawn's `withTelemetryOff` removed | 41 | **caught**: the started-worker test |
| T3 | `withTelemetryOff` compares case-sensitively | 42 | **caught**: the started-worker test only (`workerEnv`'s allowlist already drops `ort_…`) |
| N1 | flag removed in ci.yml | 50 | **caught**: node test 4 ("ci.yml: build-sidecars.mjs --smoke") |
| N2 | flag removed in desktop-macos.yml | 51 | **caught**: node test 4 |
| N3 | the `telemetry:` grep line removed from ci.yml | 52 | **caught**: node test 4 ("no telemetry: line in the run summary") |
| N4 | `smokeExtraArgs` drops the flag | 53 | **caught**: node test 4 |
| N5 | `parseArgs` ignores `--telemetry-control` | 54 | **caught**: node test 4 |
| N6 | `main()` no longer passes `smokeExtraArgs(opts)` to the smoke test | 55 | **NOT caught** (12 pass; M-6) |
| SM1 | the "video proxy and OCR" take's check dropped, with a request planted in that window | 15 | **caught**: run 2's whole-life check |
| SM2 | `TELEMETRY_QUIET_S` 25 → 2, request planted at +20 s | 16 | **NOT caught as a mutation**: the check still failed on the planted request, because `since()` reaches to the end of the one-job checks (about 38 s); the constant has no effect today (M-7) |
| SM3 | file check looks in `home/Library` instead of `home`, with `deviceid` planted in HOME | 17 | **NOT caught**: PASSED 47/47; nothing cross-checks the folders (I-3's fix would) |
| SM4 | the control's bound removed | not run (read only) | **NOT caught by any test**: `killedInTime` is information only, and no test runs `telemetry_control`; I-1 |

The baseline at f783b97: test_no_telemetry 13 passed in 28.2 s (`FR872r-1`); worker-env.test.ts 5 passed (`FR872r-2`); build-sidecars.test.mjs 12 pass (`FR872r-3`). No test failed by a time-out.

## Findings

**I-1, Important (developer code and tests). The control and U3 have no bound inside the child.**
- The smoke control waits up to 120 s for the `imported` line. It measures "killed after import" from that line, not from the library's start, and the child itself would sleep 60 s.
- U3 reads the line with no limit, and the kill comes only from the test.
- Evidence: `FR872r-60` case 6. A child that printed 4 s after its start was reported as killed 1 ms after the import, in time.
- On a slow or paused runner either child can live past the ninth second with the reporting on. On Linux the attempt goes to the local sentinel or listener. On a Mac nothing here says it would.
- Fix: start a watchdog in the child BEFORE `import onnxruntime` (`signal.alarm(3)` or `threading.Timer(3, os._exit, (0,))`), sleep at most a few seconds, join the reader for at most 5 s, and measure from the child's start. Also assert or record a failure when the bound is exceeded.

**I-2, Important (developer code). The control can remove what it did not create.**
- It removes every new path relative to the listing taken after the workers. A file written in between by another process, or by a lingering worker child (that is, evidence of a fault), is deleted and reported as "control wrote …".
- Evidence: `FR872r-60` case 4.
- Fix: take a listing right before starting the control child. Fail the run if it differs from the after-workers listing. Remove only paths absent from that fresh listing.

**I-3, Important (developer code). On a Mac the build's checks can pass while blind.**
- The 25 s and whole-life checks see only requests that go through the proxy variables. That is known for the Linux library only.
- The self-check imports onnxruntime with no proxy and no sentinel.
- The file checks look only at three guessed folders and two `.ses` places.
- "The control saw no file" passes.
- Evidence: the Mac table above, and mutation SM3 (`FR872r-17`).
- Fix:
  - adopt the recommendation of question A;
  - give the self-check the sentinel's proxy variables and a whole-life check;
  - on macOS, also poll the worker's own sockets during the 25 s (for example `lsof -a -i -p <pid>`), so that a send that bypasses the proxy is still seen.

**M-1, Minor (developer code). `is_model_download` matches anywhere in the record.**
- It accepts any record containing `hf.co` or `huggingface.co`, made anywhere in run 1 between the `/health` take and the transcription take.
- Evidence: `FR872r-14` PASSED with `CONNECT hf.co.planted.invalid:443`.
- Fix: match the exact hosts, and only during the transcription job.

**M-2, Minor (tests). No test in `test_no_telemetry.py` runs the long-lived worker path.**
- A later clearing of the variable in `__main__.main()` is caught only by the smoke test.
- Evidence: mutation p10 (`FR872r-29`).
- Fix: a U-test that starts `python -m ao_worker` with fresh folders and runs one transcription with the fake model plus the real `vad.py` (as U2 one-job does), then checks for files.

**M-3, Minor (product code, defence in depth). `jobs.child_env()` drops the variable.**
- The worker's tools therefore run without it in source runs.
- There is no reachable onnxruntime import today (ocrmypdf's rapidocr engine is never chosen and is not installed; `FR872r-ocr/imp.log`).
- Fix: force `ORT_DISABLE_TELEMETRY=1` in `child_env()`.

**M-4, Minor (developer and build code). The build runs without the switch.**
- PyInstaller, pip, manifest and the smoke process all run without it. Nothing found imports onnxruntime there, but PyInstaller's hooks could not be read here.
- Fix: build-sidecars.mjs sets `ORT_DISABLE_TELEMETRY=1` in its own environment. The program still gets the smoke test's clean environment, and the control builds its own.

**M-5, Minor (tests). U5 sees only top-level `import` statements.**
- A nested import or an `importlib` call before the switch is invisible to it.
- Evidence: p9. The behaviour tests catch the dangerous case.

**M-6, Minor (developer tests). The use of `smokeExtraArgs` in `main()` is untested.**
- Evidence: N6 (`FR872r-55`).

**M-7, Minor (developer code). The 25 s wait has no effect of its own today.**
- The one-job checks fill the time. Its mutation is not caught (SM2), and nothing records how long the worker had really lived beyond the "alive N s" text.

**M-8, Minor (developer code). Labels and leftovers.**
- The one-job and run-2 file checks share one HOME and TMPDIR, so a file written by the long-lived worker is reported under "one-job" too (`FR872r-10`).
- The control would leave a `~/.cache` or `~/Library/Caches` folder it created.

**M-9, Minor (text, README).**
- "As the first statement of two files" is not literally true: the switch comes after the docstring and `import os` (and `from __future__` in entry.py). It should say "before any other import".
- "(through `HTTPS_PROXY` when set)" is known only for the Linux library.
- "Any request during a worker's whole life fails the run" is not true for records that contain `hf.co` (M-1).
- The rest of the new section is true as built, and so are the two corrected sentences (README `--one-job` paragraph, `one_job.py` docstring).

## What I could not check

- Anything on a Mac: whether the library obeys the switch there, where it writes, and whether it uses the proxy variables.
- PyInstaller's runtime hooks and pyinstaller-hooks-contrib's hooks (not installed here).
- Whether the build-time analysis imports onnxruntime.
- The control's removal under a real home: only with a stand-in, never for real.
- The Intel-Mac set (1.23.2).
- The whole worker suite: not rerun. I ran only the three test files named in the brief and the mutations.

## Questions for the coordinator

A. **When the control sees no file:**
- (a) pass with a note;
- (b) fail when `--telemetry-control` is given;
- (c) fail on macOS only.

**I recommend (b)**, with the control run first, its look widened and its places checked for the program (I-3).

B. **The self-check's network:**
- (a) leave it unwatched;
- (b) give it the sentinel and a whole-life check.

**I recommend (b).**

C. **A Mac send that bypasses the proxy:**
- (a) accept the risk;
- (b) poll the worker's sockets (`lsof`) during the 25 s on macOS.

**I recommend (b).**

D. **`child_env()`:**
- (a) leave it;
- (b) force the variable there too (product code, a few lines and one test).

**I recommend (b).**

E. **The build environment:**
- (a) leave it;
- (b) build-sidecars.mjs sets the variable for its own children.

**I recommend (b).**

F. **I-1 and I-2:** they should be fixed before the Mac run, since that run is the one that writes under a real home.
