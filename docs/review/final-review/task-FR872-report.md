# FR-872 builder's report: onnxruntime's usage reporting switched off

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-821`, branch `fr-872-telemetry-off`. At the start: HEAD
52c0719, branch right, `status --short` empty (checked). At the end: HEAD **f783b97**, three commits on 52c0719, not
pushed. Logs and my scripts: `<scratch>` = `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29/`,
files `FR872b-*`. Scripts: `FR872b-netns.py` (inside `unshare -n`: brings up loopback only, refuses to run if the
outside is reachable, then execs the command), `FR872b-mutate.py` (one exact replacement in one file, one command, the
file's exact earlier bytes written back), `FR872b-smoke.py` (the whole `smoke_test.main()` of this worktree against
the source program, model read from `probes/hf/hub`, listing compared before and after), launchers `FR872b-worker`
(source `packaging/entry.py`), `FR872b-worker-env` (the same with the switch given from outside: a dry run of the
harness only, never a proof), `FR872b-worker-planted` / `-planted-early` + `FR872b-planted.py` (a planted fault with the
mend in place, see S-a to S-c).

```
f783b97 media worker smoke test: prove on every build that the voice filter's library writes and sends nothing
52ac243 library: every worker environment holds ORT_DISABLE_TELEMETRY=1
d780433 media worker: switch off onnxruntime's usage reporting before its first import
52c0719 media worker smoke test: one-job checks end at once, and kill at three named moments
9378a9f media worker: the one-job helper names its own pid; the smoke test compares it
10c8fcb media worker: the one-job helper is not dumpable on Linux
```
`git status --short`: empty.

## Each ruled point

| Point | Status | Commit |
|---|---|---|
| R1 a `packaging/entry.py` | **done** | d780433 |
| R1 b `ao_worker/__init__.py` | **done** | d780433 |
| R2 `workerEnv()` and the spawn | **done** | 52ac243 |
| U1 | **done** | d780433 |
| U2 self-check | **done** | d780433 |
| U2 one-job | **done differently**: the fake speech model's own voice filter is fake (see below) | d780433 |
| U3 control | **done** | d780433 |
| U4 network | **done** | d780433 |
| U5 order and form | **done** | d780433 |
| U6 version tripwire | **done** (passes at 52c0719 by nature; shown to bite by a mutation) | d780433 |
| S-a no record thrown away | **done** | f783b97 |
| S-b 25 s quiet | **done** | f783b97 |
| S-c files (smoke root and real folders) | **done**; the self-check also gets a fresh HOME and TMPDIR | f783b97 |
| S-d control `--telemetry-control` | **done** | f783b97 |
| S-e `telemetry:` line, workflows, flag | **done** | f783b97 |
| R5 text | **done** (README section and corrections, comment lines in d780433; smoke text in f783b97) | d780433, f783b97 |

### R1 (d780433)

- `ao_worker/__init__.py` (+4): `import os`, one comment line, `os.environ["ORT_DISABLE_TELEMETRY"] = "1"` right after
  the docstring.
- `packaging/entry.py` (+6 −2): after `from __future__ import annotations`: `import os`, one comment line, the
  assignment, then `import multiprocessing` and `import sys` (marked `# noqa: E402`).
- Comment at both: `# FR-872: keep first; onnxruntime reports usage to an outside host unless this is set before its first import.`
- Nothing else about the library is changed.

### U1 to U6 (`services/media-worker/tests/test_no_telemetry.py`, new, 13 tests)

Each child: `env` built from scratch (PATH, LANG, fresh HOME, XDG_CACHE_HOME, TMPDIR under `tmp_path`, all six proxy
variables at a TCP listener the test opens on 127.0.0.1 that records each connection and its first line, NO_PROXY and
no_proxy empty). "The files" exactly as ruled, searched with `rglob` under the three folders.

- **U1** (`test_u1_...[absent|zero|false]`): child `import ao_worker; import onnxruntime;` `transcribe.speech_regions`
  on 1 s of silence (get_speech_timestamps -> get_vad_model -> InferenceSession, as transcribe.py does), prints the
  variable, sleeps 1 s. Asserts no file, then `VAR='1'` inside the child, then no connection.
  First failure at 52c0719 (`FR872b-2-red-U1.log`, after I put the file assertion first):
  `AssertionError: onnxruntime wrote its telemetry files (starting value None)` with
  `['cache/Microsoft', 'cache/Microsoft/DeveloperTools/.onnxruntime', '.../deviceid', '.../onnxruntime.db', 'tmp/.ses']`;
  the same for `'0'` and `'false'` (so `false` leaves it on, like `0`). In the very first red run
  (`FR872b-1-...log`) the order was the other way and the message was `VAR=None` / `VAR='0'` / `VAR='false'`.
- **U2 self-check** (`[absent|zero]`): `python packaging/entry.py --self-check`; also asserts the self-check reported
  onnxruntime and `silero-vad: loaded` (not empty). Red at 52c0719: `onnxruntime wrote its telemetry files (starting
  value None)` / `('0')` with the same five paths.
- **U2 one-job, done differently.** The brief says the voice filter is real with the fake speech model; it is not:
  `packages/library/tests/fixtures/fake-speech/faster_whisper/vad.py` answers "everything is speech" without
  onnxruntime, so a test through it could never fail. The test builds, in `tmp_path`, a `faster_whisper` package made
  of the fake's `__init__.py`, `tokenizer.py`, `utils.py` (plus `get_assets_path()` pointing at the installed
  package's assets) and the INSTALLED package's own `vad.py`, with a wrapper on `get_vad_model` that writes a mark
  naming the session's module. Then `python -m ao_worker.one_job` (PYTHONPATH = that folder) with one request
  (`returnText`); asserts exit 0 and `done`, the mark says `onnxruntime...` (the real model was built), no file, no
  connection. Red at 52c0719: `onnxruntime wrote its telemetry files in the one-job helper` (five paths).
- **U3** control: child imports only onnxruntime (variable absent), prints `imported`, is killed 1 s after that line;
  asserts `ended <= 5` s after the import, no connection, and that `deviceid` and `.ses` DID appear, else the ruled
  message. Passes at 52c0719 and after (as it must).
- **U4**: child as U1, prints `built`, lives 20 s; asserts it lived ≥ 19.5 s, the listener accepted nothing, no
  file. Red at 52c0719 (the one allowed run, see below): `AssertionError: the child connected to the proxy:
  ['CONNECT mobile.events.data.microsoft.com:443 HTTP/1.1', 'CONNECT mobile.events.data.microsoft.com:443 HTTP/1.1']`.
- **U5**: with `ast`, (1) a top-level `os.environ["ORT_DISABLE_TELEMETRY"] = ...` exists and comes before the first
  top-level import other than `os`, `sys`, `__future__`; (2) exactly one such switch, its value the constant `"1"`, no
  `setdefault(...)` call naming the variable, no other assignment/deletion of it in the file. Red at 52c0719:
  `__init__.py: no top-level os.environ['ORT_DISABLE_TELEMETRY'] = ...` and `entry.py: one top-level switch expected,
  found 0` (and the two siblings).
- **U6**: `^onnxruntime==1.32.0` in `constraints-macos-arm64.txt` and `metadata.version("onnxruntime") == "1.32.0"`, with
  the ruled message. It passes at 52c0719 by nature.

**Fails again without the mend** (each by `FR872b-mutate.py`, file restored byte for byte, "restored: True" in each
log; U4 deselected in these runs so that nothing could try to send):
- R1 b removed (`FR872b-7-out-R1b.log`): U1 ×3, U2 one-job, U5 ×2 for `__init__.py` fail (6 failed, 6 passed).
  U2 self-check still passes (entry.py's own switch).
- R1 a removed (`FR872b-8-out-R1a.log`): U2 self-check ×2, U5 ×2 for `entry.py` fail (4 failed).
- `setdefault` in `__init__.py` (`FR872b-9`): U1 zero and false (files appear), U5 ×2 fail.
- value `"true"` in entry.py (`FR872b-10`): U5 form fails ("must assign the string '1', not 'true'").
- an `import json` before the switch in `__init__.py` (`FR872b-11`), `import multiprocessing` before it in entry.py
  (`FR872b-12`): U5 order fails.
- pin changed to 1.32.1 (`FR872b-13`): U6 fails with the ruled message.

### R2 (52ac243)

`packages/library/src/worker-client.ts` (+18 −4): a constant `TELEMETRY_OFF`, a function `withTelemetryOff(env)`
(drops every key whose upper case is `ORT_DISABLE_TELEMETRY`, then sets `ORT_DISABLE_TELEMETRY: "1"`); `workerEnv()`
returns `withTelemetryOff(out)`; the spawn's env is `withTelemetryOff({...workerEnv(process.env), ...opts.env,
AO_WORKER_PORT, PYTHONUNBUFFERED})`. Other spellings are dropped because on Windows names are case-insensitive.

Tests in `src/worker-env.test.ts` (+30): `workerEnv` with the variable absent, and with `ORT_DISABLE_TELEMETRY: "0"`,
`ort_disable_telemetry: "0"`, `Ort_Disable_Telemetry: "false"` gives exactly `[["ORT_DISABLE_TELEMETRY","1"]]`; a
started stand-in worker (node, records its environment) with `process.env.ORT_DISABLE_TELEMETRY = "0"` and
`opts.env = {ORT_DISABLE_TELEMETRY: "0", ort_disable_telemetry: "0"}` sees exactly that one entry. The two earlier
key-list tests now expect `ORT_DISABLE_TELEMETRY` in the list (2 lines changed).
- Red at 52c0719's code (`FR872b-15-R2-red.log`): `expected undefined to be '1'` and `expected [ …(2) ] to deeply
  equal [ [ 'ORT_DISABLE_TELEMETRY', '1' ] ]` (2 failed, 3 passed).
- Green `FR872b-16` (5 passed). Mend out: spawn wrapper removed (`FR872b-17`): the spawn test fails; `workerEnv`'s
  wrapper removed (`FR872b-18`): the three `workerEnv` tests fail.

### R4 (f783b97), `services/media-worker/packaging/smoke_test.py` (+273 −12)

- **S-a**: `Sentinel` keeps every record with its time (`log`), `take(expect=None)` returns the records since the last
  take and never clears; `expect` marks records as expected; `unexpected()` gives every record of the sentinel's
  life not expected. The dropped takes became checks: "one-job: no network request by the worker before the one-job
  checks" and "no network request while making the video proxy and the OCR (run 2)". Run 1's take after the
  transcription without a model marks only Hugging Face records (`huggingface.co`, `hf.co`) as expected. At the end
  of each run (after the worker is killed, before the sentinel closes): "run N: no network request by the worker,
  its helpers or their libraries during the worker's whole life (beyond what a check expects)".
- **S-b**: `first_transcription` = the moment run 2's first transcription is submitted; after `run_one_job`, a wait
  only for what is missing up to 25 s, then "no network request by the worker's libraries in the 25 s after its
  first transcription (run 2)" (records since that moment, worker alive). With the model or clip missing it is a
  `missing(...)`. In the runs here the one-job checks filled the time (the check reported "alive 38 s after it began").
- **S-c**: `telemetry_files()`; check "…none of the voice filter library's telemetry files … under the program's HOME
  and TMPDIR" after the self-check, after run 1, after the one-job checks, after run 2. The self-check now runs with a
  fresh HOME and TMPDIR under its own temporary folder (it had `HOME` = the system temp folder and no TMPDIR), removed
  afterwards. `real_listing()` (macOS and Linux only): mtime and size of everything at and under
  `<real home>/Library/Caches|.cache|Library/Application Support/Microsoft/DeveloperTools/.onnxruntime` (real home from
  `pwd`) and of `.ses` in `tempfile.gettempdir()` and `/tmp`; taken before the self-check and after run 2; check
  "nothing new or changed in the real user's folders…".
- **S-d**: `--telemetry-control`: `sys.executable -I -c` importing onnxruntime, env from scratch (PATH, fresh HOME,
  fresh TMPDIR, LANG, proxies at a new sentinel, NO_PROXY empty; no XDG_CACHE_HOME, no variable); killed right after
  its `imported` line (measured 2 to 5 ms; `killedInTime` against 3 s). Records places (fresh home/…, fresh tmp/…,
  real …) as information, removes under the real home only paths in neither the first nor the after-workers listing,
  by exact path, deepest first, then the `DeveloperTools` and `Microsoft` folders above them only if they did not
  exist before and are empty. Import failure or no file are said in the line.
- **S-e**: `telemetry_line()`; printed and stored as `info.telemetryLine`. `build-sidecars.mjs`: new option
  `--telemetry-control` (parseArgs) and `smokeExtraArgs(opts)` (the smoke test's options that follow from ours),
  used at the smoke invocation (line ~322, `run(py, ["-I", …smoke_test.py, …])`). `ci.yml` line 322
  `build-sidecars.mjs --smoke --telemetry-control`; `desktop-macos.yml` line 277 `--skip-build --smoke
  --telemetry-control`; each has `grep -ho 'telemetry: [^"]*' apps/desktop/sidecars/*.smoke.json …` beside the
  `one-job:` grep (`|| true`; the smoke step's exit code is the gate). `scripts/build-sidecars.test.mjs`: the
  `none` object gains `telemetryControl: false`; a new test checks the pass-through, that a plain run passes nothing,
  that smoke_test.py has the option, and that every `build-sidecars.mjs …--smoke…` line of both workflows carries the
  flag and both have the grep line.

The `telemetry:` line as printed here (final code, `FR872b-26-smoke-final.log`, source program, mend in place):
```
telemetry: no file, no request in 25 s; control wrote fresh home/.cache/Microsoft/DeveloperTools/.onnxruntime, fresh tmp/.ses
```
At 52c0719 (`FR872b-5-SEND2-smoke-red-at-head.log`):
```
telemetry: FILES FOUND (20), 6 REQUEST(S) in 25 s, 6 UNEXPECTED REQUEST(S) in the workers' lives; control wrote fresh home/.cache/Microsoft/DeveloperTools/.onnxruntime, fresh tmp/.ses
```
(the count then counted duplicates; the final code counts distinct paths, and spells the second part in lower case.)

**Red at 52c0719** (the new smoke code, the product at 52c0719, source program on Linux, sending run 2 below): FAILED
41/47. Failed: self-check files (five paths under its fresh home/tmp); run 1 files; one-job files; "no network request
… in the 25 s after its first transcription (run 2)" with `['CONNECT mobile.events.data.microsoft.com:443'] × 6`;
"run 2: … whole life" with the same six; run 2 files. Run 1's whole-life check PASSED at the head: run 1's worker
lives less than 9 s after its voice filter loads, so there only the file checks catch it.

**Fails again without the mend.** Taking R1 out again for a smoke run would be a third run that lets the library try
to send, which the brief does not allow; the red run at 52c0719 is exactly "R1 out" for the smoke test. To show each
new check bites without the library, I planted a fault with the mend in place: in worker mode the launcher starts a
small Python that, after 10 s (`FR872b-24`) or 3 s (`FR872b-25`), writes `deviceid` under `$HOME/.cache/Microsoft/
DeveloperTools/.onnxruntime/`, `.ses` in `$TMPDIR`, a stand-in file that the driver adds to `real_places()`, and makes
one request `https://planted.invalid/` through the proxy. Caught: run 1 whole life (3 s variant: `['CONNECT
planted.invalid:443']`), run 1 / one-job / run 2 files, the existing "while transcribing" check (3 s variant), the
25 s check, run 2 whole life, the real-folder listing (the stand-in path). In the 10 s variant, run 1's worker had
ended first: the planted child was "left behind" (existing check) and its request came after the sentinel closed.
Not exercised by a fault: the new "while making the video proxy and the OCR" check (both jobs end within 3 s here),
and the control's removal under the real home (on Linux the control writes into its fresh HOME).

**Dry run** before the sending run (`FR872b-4`, launcher `FR872b-worker-env`, head product with the switch given from
outside, to make sure the one red run would not be wasted on a bug of the harness): PASSED 47/47.

### R5

- README section "What the worker's libraries would do by themselves" (after "Privacy rules"): the finding in four
  sentences, the switch and the two places, the app's second guard, the tests, a pointer to the smoke checks, and in
  bold "At every change of onnxruntime's version, read its `Privacy.md` and run these again."
- Corrected: README's `--one-job` paragraph and `one_job.py`'s docstring said onnxruntime "keeps a device id and a small
  database file … with no word, path or name in them" (they hold the program's path); now they say it writes none and
  sends nothing because its reporting is switched off (FR-872).
- One comment line above `onnxruntime==` in each constraints file pointing to the section; the Intel-Mac one says that
  set is not shipped and its onnxruntime is not checked. `manifest.py` and `build-sidecars.mjs` ignore comment lines
  (`parseConstraints` and `read_pins`; node test and suite pass).
- README "Smoke test" paragraph describes the new checks and the line.

## Runs that let the library try to send (two in all)

Both inside `unshare -n` with `FR872b-netns.py` (loopback up only; it checked `8.8.8.8:53` unreachable, "Network is
unreachable", before exec), every proxy variable at a local listener/sentinel, NO_PROXY empty:
1. `FR872b-3-SEND1-red-U4.log`: pytest `-k u4` at 52c0719. The test's listener accepted two connections, first lines
   `CONNECT mobile.events.data.microsoft.com:443 HTTP/1.1` twice (nothing answered; connection closed).
2. `FR872b-5-SEND2-smoke-red-at-head.log`: the whole new smoke test against the source program at 52c0719. Run 2's
   sentinel recorded `CONNECT mobile.events.data.microsoft.com:443` six times (refused with 403); run 1's sentinel and
   the control's sentinel recorded nothing.

Every other command that started the worker's Python had `ORT_DISABLE_TELEMETRY=1` in its own environment (pytest,
the smoke driver, vitest); the children my tests start on purpose without it (U1 to U3, the smoke workers which get a
scratch environment, the control) never lived 9 s without the switch except in the two runs above. Most of my test and
smoke runs were also inside the empty namespace; the final worker suite, the vitest, typecheck and node runs were not.

## Results of every run

| Log `FR872b-…` | What | Result |
|---|---|---|
| 1 | test file at 52c0719 without U4 | 10 failed, 2 passed (U3, U6), 7.6 s |
| 2 | U1 at 52c0719 (file assertion first) | 3 failed, 4.6 s |
| 3 | **send 1**: U4 at 52c0719 | 1 failed, 20.7 s |
| 4 | smoke dry run, switch from outside | PASSED 47/47 |
| 5 | **send 2**: smoke at 52c0719 | FAILED 41/47, 62 s |
| 6 | test file with R1 | 13 passed, 28.0 s |
| 7 to 13 | mutations (above) | each fails as listed, files restored |
| 14 | test_no_telemetry + test_one_job + test_packaging_entry, R1 + text | 68 passed, 40.8 s |
| 15 / 16 | worker-env.test.ts red / green | 2 failed 3 passed / 5 passed |
| 17 / 18 | R2 mend out (spawn / workerEnv) | 1 failed / 3 failed, restored |
| 19, 28 | `pnpm run typecheck` (packages/library) | exit 0 |
| 20, 30 | `node --test scripts/build-sidecars.test.mjs` | 12 pass |
| 21 / 22 | flag pass-through removed / workflow flag removed | 1 fail each, restored |
| 23 | smoke green (R1, R4) | PASSED 47/47, 69 s |
| 24 / 25 | smoke with planted fault (10 s / 3 s) | FAILED 41/47 (82 s) / 39/47 (67 s), as intended |
| 26 | smoke final (final code) | PASSED 47/47, 65 s; probes/hf unchanged |
| 27 | worker suite, `ORT_DISABLE_TELEMETRY=1` | 499 passed, 6 skipped, 159.9 s |
| 29 | vitest worker-client.test.ts + worker-env.test.ts | 37 passed, 11.3 s |

No test failed by a time-out; nothing was run a second time for that. Each smoke run stayed under 90 s. The model
folder `probes/hf` was unchanged in every smoke run. No process of mine is left; at the end `ps` showed two
`packaging/entry.py` / one-job processes whose working folder is the worktree `fr-825` (another agent's), not mine.
I removed only my own `FR872b-planted-ses` (twice, created by the planted runs) and `FR872b-head-smoke_test.py` (a copy
for a lint comparison), by exact name.

## Anything else seen

- No other request reached a sentinel or the listener in any run with the switch in place; run 1's transcription
  without a model made no request at all (the worker answers TOOL_NOT_INSTALLED without trying a download), so the
  "expected" mark matched nothing here.
- I did not run strace; the file checks look only for the library's file names, so this is not a proof that nothing
  else writes outside its folders.
- The machine's real `/root/.cache/Microsoft/DeveloperTools/.onnxruntime/onnxruntime.db` was modified at 02:12 today by
  some other process (not this worktree's runs, which all had the switch or a scratch HOME); `/tmp/.ses` is from 27
  Oct. Other agents' test runs here (without the switch) can touch these at any time, so on this shared machine the
  real-folder check could fail for a reason that is not the program's. It did not in my runs. CI runners have no
  such neighbours.

## Unsure, and what only a Mac run can show

- Whether the macOS arm64 onnxruntime 1.32.0 honours `ORT_DISABLE_TELEMETRY` inside the PyInstaller program, where it
  writes when on (XDG/`~/.cache`, `~/Library/Caches`, elsewhere?), and whether `.ses` goes to `$TMPDIR` there. The
  control's `places` in the Mac run's `telemetry:` line will say where it writes; the checks will say whether the
  program writes or sends. If the Mac library writes somewhere not in the listed places, the real-folder check will
  not see it (the control would show it as information only if it is under the fresh HOME/TMPDIR or a listed place).
- PyInstaller runs its own runtime hooks before `entry.py`; this spec adds none and I know of none that imports
  onnxruntime, but only the Mac build shows it.
- The Intel-Mac set (onnxruntime 1.23.2) is not checked by anything here.
- U5 looks at top-level statements only: an import nested in a top-level `if`/`try` before the switch would not be
  seen.
- The control's removal under the real home has not run for real (Linux writes into the fresh HOME).
- U2 one-job uses a composed fake package (fake model + the installed real `vad.py`), not the fixture as is.
