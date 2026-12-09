# FR-875 / FR-876: builder's report

Worktree /home/user/AlexandrineOxiana/.claude/worktrees/fr-821, branch fr-875-offline. Start checked: head 3f59b18,
branch fr-875-offline, `git status --short` empty. New head **53e9846**. Two commits:

- 0d41358 "FR-875/FR-876: force the hub's offline and no-usage switches and deno's no-update switch with FR-872's" (part A)
- 53e9846 "FR-875/FR-876: refuse a speech model folder that lacks any file of the model's install" (part B)

Both commits end with the two trailer lines from the brief. `git status --short` is empty at the end. Nothing was pushed.

## 1. What I built, file by file

Part A (three more switches, forced the same way as `ORT_DISABLE_TELEMETRY=1`):

- `services/media-worker/ao_worker/__init__.py`: under FR-872's comment (kept), a two-line comment says what each new
  switch stops. A loop then removes every spelling of the four names (any letter case), and four plain assignments
  `os.environ["X"] = "1"` follow. All of this comes before any other import. I kept four literal assignments rather
  than a loop over a tuple. That way FR-872's U5 checks (a top-level assignment of the constant "1", before every
  other import) can be run for each name unchanged. So the names appear twice: once in the removal loop and once in
  the assignments.
- `services/media-worker/packaging/entry.py`: the same lines, in the same place.
- `services/media-worker/ao_worker/one_job.py`: unchanged. U7 proves that `import ao_worker.one_job` leaves all four
  set to "1" in one spelling, from every starting state.
- `services/media-worker/ao_worker/jobs.py`: a new `OFF_SWITCHES` tuple (one place). `child_env` removes every
  spelling of the four names and then sets all four to "1". This replaces FR-872's single-name code. Every child the
  worker starts goes through `child_env`. I checked `JobContext.popen` (its `extra_env` never holds these names),
  `tools.run_version`, `tools._list_langs`, `download.py:355,390` and `video_proxy.py:49`.
- `packages/library/src/job-process.ts`: `withTelemetryOff` keeps its name and export. A const `OFF_SWITCHES` names
  the four. Every key whose upper-case form is one of them is dropped, and then all four are set to "1". The comment
  is updated, and so is the `jobProcessEnv` comment.
- `packages/library/src/worker-client.ts`: unchanged, as the brief asks. Its import line is untouched. The comment
  above `workerEnv` (line 1880) still says only "plus ORT_DISABLE_TELEMETRY=1 (FR-872)". The code does force all
  four, through `withTelemetryOff`.
- `apps/desktop/scripts/launch-check.mjs`: the three names are added to `HELPER_NAMES` (with a comment line) and to
  `WORKER_MUST_HAVE`, and the doc comment above `WORKER_MUST_HAVE` is extended.
- `apps/desktop/scripts/build-sidecars.mjs`: **NOT changed. I stopped A4 under the brief's exception.** See section 3.
- `packages/library/tests/fixtures/fake-speech/ao-worker` (A5): unchanged. It neither sets nor passes FR-872's
  switch by name.
- Tests: `tests/test_no_telemetry.py` (U5 runs for each of the four names; new U7 and U8), `tests/test_api.py`,
  `src/worker-env.test.ts`, `src/fr828-own-process.test.ts`, `scripts/launch-check.test.mjs`.

Part B (refuse an incomplete model folder):

- `services/media-worker/ao_worker/transcribe.py` (`model_path`, lines 113-123): after `download_model(...,
  local_files_only=True)` has found the folder, every file in `toolpins.MODEL_PINS[name]` must be a file there
  (`Path.is_file()`). That list is the one `_model_component` downloads from, so `large-v3`'s
  `preprocessor_config.json` and `vocabulary.json` are included. The first missing file gives the existing
  `MODEL_UNAVAILABLE` and the existing sentence, word for word: "the {name} model on disk is incomplete or damaged;
  install it again from the Optional tools screen". The tool is still `speech-{name}`. The log line is "the %s speech
  model on disk has no %s; not downloading", with the file name only. For `model.bin` that is the old log line,
  unchanged. The old `model.bin` check is gone: `model.bin` is in every list, so there is now one code path. No new
  sentence a person can see was added.
- Test fixtures that planted only `model.bin` now plant the tiny model's four files:
  - `tests/test_one_job.py`: the helper class reads `MODEL_PINS["tiny"]`.
  - `tests/test_no_telemetry.py`: the two U2 tests use a hand-written `TINY_FILES`. I wrote it by hand so that the
    pytest process does not import `ao_worker`. If the toolpins list grows, U2 fails loudly.
  - `src/fr828-own-process.test.ts`: K20.
  `e2e/fixtures.ts` already writes those four files, and the e2e tests use only `tiny` and `medium`, so I left it.

### Switch × place table

"set" = forced to "1" there, other spellings removed first.

| Place | ORT_DISABLE_TELEMETRY | HF_HUB_OFFLINE | HF_HUB_DISABLE_TELEMETRY | DENO_NO_UPDATE_CHECK |
|---|---|---|---|---|
| A1 `ao_worker/__init__.py` (removal loop at 7-9) | set, line 10 | set, line 11 | set, line 12 | set, line 13 |
| A1 `packaging/entry.py` (removal loop at 26-28) | set, line 29 | set, line 30 | set, line 31 | set, line 32 |
| A1 one-job helper | through `__init__` (U7 proves it) | same | same | same |
| A2 `jobs.py` `child_env` (tuple at line 44, removal 53, set 55) | set | set | set | set |
| A3 `job-process.ts` `withTelemetryOff` (list at line 56, removal 61, set 62): long-lived worker and each job process | set | set | set | set |
| A4 `build-sidecars.mjs` `childEnv` | set (FR-872, unchanged) | **not set: stopped** (section 3) | not set (A4 stopped as a whole) | not set (A4 stopped as a whole) |
| A6 `launch-check.mjs` `HELPER_NAMES` / `WORKER_MUST_HAVE` | listed (FR-872) | listed, lines 534 and 607 | listed, lines 534 and 607 | listed, lines 534 and 607 |
| A5 fake worker | not needed (it names no switch) | not needed | not needed | not needed |

## 2. What decides "installed" for the screen, and B2

- **The worker**: `tools.catalogue()` (behind `GET /tools`) calls `component_status` and then `tools._model_status`
  (tools.py:290). It reads `refs/main` and opens that snapshot. `installed` is true when `model.bin` is a file there.
  `usable` is true when **every** file of `MODEL_PINS[name]` is a file (`is_file()`, the same rule as B1) and, for
  the pinned revision, each file has its pinned size. So for the files it checks more than B1 does.
- **The screens**: the list of installed speech models that a person picks from (`useSpeechModelsRead`,
  packages/ui/src/components/MissingToolNotice.tsx:170) counts a model only if `t.installed && t.usable`. A folder
  without `tokenizer.json` is therefore offered as not installed. The Optional tools screen
  (packages/ui/src/screens/ToolsSetup.tsx:540-554, 636) shows "Installed, but it does not run on this computer" and
  "Remove it and install it again." with an Update button.
- **The service**: `requireModel` (apps/library-service/src/routes/transcription.ts:38-46) refuses only when
  `installed === false`. An incomplete folder (model.bin present) passes there. The job then reaches the worker,
  which now refuses it with MODEL_UNAVAILABLE and the existing sentence. No outside contact happens.
- **B2 was not built, because it was not needed.** The screen's rule already checks at least what B1 checks (every
  pinned file as a file, plus sizes), so the screen never offers a model that the worker then refuses. I did not
  merge the two into one function, because the brief makes that conditional on the screen checking less.
- **Installing over an incomplete folder (checked by reading only, not run).** `tools._needs_install` (tools.py:581)
  is true when `not (installed and usable)`. So both `tool.update` (the Update button) and `tool.install` put the
  model on the to-do list. `install_component` then downloads every pinned file into a staging folder
  (`save_as=snapshots/<rev>/<file>`) and writes `refs/main`. It checks the staged folder with
  `component_status(c, base=files)`, which requires every file, and swaps it in for the old folder (`_swap`). So the
  missing file is written, together with all the others.

## 3. Where I stopped: A4 (the brief's exception)

If `build-sidecars.mjs`'s `childEnv` forced `HF_HUB_OFFLINE=1`, a smoke-test step would fail. That environment is
given to every program the build starts, the smoke test's own Python included. The failing step is
`smoke_test.ensure_model` (packaging/smoke_test.py:1129-1149), which runs in the smoke test's own Python. On a
cache miss it downloads the tiny model with `faster_whisper.utils.download_model("tiny", cache_dir=...)`, which is
`huggingface_hub.snapshot_download`. With `HF_HUB_OFFLINE=1` in its environment the library refuses
(constants.py:194 reads the switch). `ensure_model` then returns `(False, "tiny model could not be downloaded:
LocalEntryNotFoundError")`, and the transcription checks fail for lack of the model. build-sidecars.mjs:10 says so:
"The smoke test fails when a fixture, the speech model or a tool it needs is missing". CI caches that folder (ci.yml
317-318, key `ao-worker-smoke-models-tiny-v1`), so this shows only on a cache miss: a first run, a changed key or an
evicted cache. I changed nothing in smoke_test.py and nothing in build-sidecars.mjs, not even the two harmless
switches, because the brief says to stop that part. The coordinator can choose among these options:

1. Add only `HF_HUB_DISABLE_TELEMETRY` and `DENO_NO_UPDATE_CHECK` to `childEnv`. Neither breaks the download.
2. Have smoke_test.ensure_model download with the switch explicitly off. That is a change to smoke_test.py and a
   separate task.
3. Leave the build alone. The packaged program forces all four itself (entry.py), and the smoke test builds the
   program's environment from nothing.

`scripts/build-sidecars.test.mjs` still passes unchanged (14 of 14).

## 4. New tests and their first failure (each seen to fail by an assertion before the code)

| Test | First failure (log FR875-1/2/3/4/5/12) |
|---|---|
| test_no_telemetry `test_u7_every_switch_is_one_and_in_one_spelling_only` (9 cases: `import ao_worker`, `import ao_worker.one_job`, `packaging/entry.py` run with `runpy`, each from an empty start, from "0" in upper case, and from "0" in every spelling) | `AssertionError: after import ao_worker (starting environment: absent) the switches are SWITCHES=[["ORT_DISABLE_TELEMETRY", "1"]]`; for "other spellings": `... [["DENO_NO_UPDATE_CHECK", "0"], ["Deno_No_Update_Check", "0"], ...]` |
| test_no_telemetry U5 for the three new names × two files (12 cases) | `AssertionError: entry.py: no top-level os.environ['HF_HUB_OFFLINE'] = ...` and `one top-level switch HF_HUB_OFFLINE expected, found 0` |
| test_no_telemetry `test_u8_the_hub_refuses_a_download_and_asks_nothing` | `AssertionError: {'CONSTANTS': '{"offline": true, "telemetry_off": false}', ...}` (HF_HUB_DISABLE_TELEMETRY was not yet set by the worker) |
| test_api `test_child_env_forces_every_switch_in_one_spelling` (absent, zero, false) | `assert [('ORT_DISABL...EMETRY', '1')] == [('DENO_NO_UP...EMETRY', '1')]` and, for zero/false, `assert [('DENO_NO_UP...e', '0'), ...] == ...` |
| test_api `test_child_tools_run_with_...` (extended: the real fake yt-dlp's environment) | `assert {'ORT_DISABLE..._CHECK': None} == {'ORT_DISABLE...E_CHECK': '1'}` |
| worker-env.test.ts "FR-875/FR-876: always forces all four switches ..." | `expected [ [ 'ORT_DISABLE_TELEMETRY', '1' ] ] to deeply equal [ …(4) ]` |
| worker-env.test.ts "FR-875/FR-876: a started worker gets all four ..." | `expected [ …(10) ] to deeply equal [ …(4) ]` |
| worker-env.test.ts, the two existing exact-key tests (updated) | `expected [ 'AO_TOOLS_DIR', …(2) ] to deeply equal [ 'AO_TOOLS_DIR', …(5) ]` |
| fr828 "FR-875/FR-876: jobProcessEnv: a parent's switches ..." | `expected [ [ 'ORT_DISABLE_TELEMETRY', '1' ] ] to deeply equal [ …(4) ]` |
| fr828 R16 and "jobProcessEnv: the allow-list ..." (exact objects updated) | `expected { PATH: '/bin', LANG: 'C', …(5) } to deeply equal { …(8) }` |
| launch-check.test.mjs "FR-875/FR-876: the worker may carry ... MUST carry all four" | `+ 'the worker received HF_HUB_OFFLINE, which is not on the allow-list'` (and the same for the other two) |
| test_transcribe `test_incomplete_model_folder_is_refused_and_never_loaded` (9 name/file pairs × removed, a folder, a dangling link) | for every non-model.bin pair: `AssertionError: the speech library's loader was called on a folder without tokenizer.json (removed)` (the spy's call list). The three `model.bin` pairs passed from the start ("the model.bin case as today"). |
| test_transcribe `test_model_path_refuses_a_folder_without_tokenizer_json` | `AssertionError: model_path returned a folder without tokenizer.json` |
| test_transcribe `test_complete_model_folder_is_loaded_as_today` (four models) | green from the start: it pins today's behaviour |

FR-872's launch-check test ("FR-872: the worker may carry the switch ...") had two lines adapted, because
`WORKER_MUST_HAVE` now holds five names. Its "lacking" case now leaves out only `ORT_DISABLE_TELEMETRY`, and it still
checks that exact message.

About U8. Its library-proof part (the call is refused offline and the listener records nothing) cannot be red
without the switch. As the brief says, I only reasoned through that case and never ran it. Without
`HF_HUB_OFFLINE`, `hf_hub_download` sends a HEAD request to huggingface.co through the proxy variables, and the
listener would record it. The test is red by its `telemetry_off` assertion instead. While I was setting up the
mutations, I found and fixed a weakness before running them. The worker's removal loop deletes every spelling, so a
fault in the worker could have removed the child's own `HF_HUB_OFFLINE=1`. U8's child therefore now records what
the worker left (`WORKER_SET`, asserted to be '1') and then sets `HF_HUB_OFFLINE=1` itself before it imports
`huggingface_hub`. The call never runs without the switch, even in a mutation. This fix is part of commit 0d41358.
The refusal is asserted exactly as `LocalEntryNotFoundError` raised from `OfflineModeIsEnabled` (file_download.py
1862, 2001).

## 5. Mutations

Each mutation was one text change, one test file inside the network namespace, and a restore with `git checkout --
<file>`. The driver is `.../scratchpad/r29/FR875-mut.py`, with logs `FR875-mut-<id>.log`. 29 mutations were run.
**All were caught, all by assertion, none by a time-out.** The launch-check logs contain the word "timeout" only in
other tests' names; the failures are `ERR_ASSERTION`.

| Mutation | Caught by | How |
|---|---|---|
| init: leave out ORT / HF_HUB_OFFLINE / HF_HUB_DISABLE_TELEMETRY / DENO (4) | U5 (2 cases) + U7 (6 cases); for OFFLINE also U8 `WORKER_SET`, for TELEMETRY also U8 `telemetry_off` | assertion |
| entry.py: leave out each of the four (4) | U5 (2) + U7 entry.py cases (3) | assertion |
| jobs.py: each of the four left out of `OFF_SWITCHES` (4) | test_api `..._every_switch_in_one_spelling` (3); ORT also FR-872's 3; the others also the yt-dlp test | assertion |
| engine: each of the four left out of `OFF_SWITCHES` (4) | worker-env.test.ts: the four-switch tests, both exact-key tests; ORT also FR-872's two | assertion |
| launch-check: HF_HUB_OFFLINE left out of WORKER_MUST_HAVE; DENO left out of HELPER_NAMES (2) | launch-check.test.mjs FR-875/FR-876 test | assertion |
| set only if absent, worker `__init__` (setdefault, no removal) | U5 (all 8 for the file) + U7 zero / other spellings | assertion |
| set only if absent, entry.py | U5 (8) + U7 (2) | assertion |
| set only if absent, jobs.py | test_api zero/false cases (4) | assertion |
| set only if absent, engine | worker-env: the two started-worker tests (FR-872's and the new one) | assertion. Note: the `workerEnv(...)` unit tests cannot catch it, because `workerEnv`'s allow-list never copies these names. Only `startWorker`, where `opts.env` goes straight into `withTelemetryOff`, shows it. |
| other-spelling removal dropped: `__init__` / entry.py / jobs.py / engine (4) | U7 "other spellings" (2 / 1 cases); test_api zero/false (4); worker-env started-worker tests (2) | assertion |
| B1 narrowed back to model.bin only | test_transcribe: 24 non-model.bin cases + `model_path` test (25) | assertion |
| B1 moved after the loader's call | 28 cases (the model.bin ones too, because the spy is called) | assertion |
| B1 with a hand-written list lacking large-v3's extras | `complete...[large-v3]` (the complete folder is refused) + the 6 large-v3 extra-file cases | assertion |

Not caught: none.

## 6. Final runs (all at head 53e9846; logs in .../scratchpad/r29/)

All Python runs: `HOME=<scratch>/FR875-home ORT_DISABLE_TELEMETRY=1 unshare -n ... FR872c-netns.py nice -n 10
.venv/bin/python -m pytest <file>`. Vitest also ran inside the namespace.

| Run | Result | Log |
|---|---|---|
| tests/test_no_telemetry.py | 65 passed (77 s) | FR875-21.log |
| tests/test_one_job.py | 59 passed | FR875-22.log |
| tests/test_transcribe.py | 39 passed, 3 skipped, **4 errors** (see section 7, point 1) | FR875-23.log |
| tests/test_tools.py (toolpins and the catalogue) | 62 passed | FR875-24.log |
| tests/test_packaging_entry.py | 7 passed | FR875-25.log |
| tests/test_api.py | 40 passed | FR875-26.log |
| tests/test_transcribe_cancel.py | 11 passed | FR875-27.log |
| packages/library src/worker-env.test.ts | 7 passed | FR875-28.log |
| packages/library src/fr828-own-process.test.ts | 71 passed | FR875-29.log |
| packages/library `pnpm run typecheck` (tsc -p tsconfig.json) | exit 0 | FR875-30.log |
| root `node --test scripts/build-sidecars.test.mjs` | 14 of 14 | FR875-31.log |
| apps/desktop `node --test scripts/launch-check.test.mjs` | 66 of 66 | FR875-32.log |

No test failed only by a time-out, so none needed a second run. No process of mine is left. In the scratch folder I
removed my temporary files by exact name. I kept the logs, `FR875-mut.py` and `FR875-home/` (the temporary HOME of
the runs).

## 7. What I am unsure of, and things to know

1. **test_transcribe.py's four `tiny_on_disk` tests now error in a process that imported ao_worker first.** They
   are `test_transcribes_speech_clip`, `test_model_on_disk_loads_without_any_network_contact`,
   `test_damaged_model_on_disk_is_reported_and_not_downloaded` and `test_silence_yields_no_unflagged_segments`.
   Their fixture downloads the tiny model in the pytest process
   (`download_model("tiny", cache_dir=...)` without `local_files_only`). The `worker_env` fixture imports
   `ao_worker.jobs` first, which now sets `HF_HUB_OFFLINE=1` before `huggingface_hub` is first imported, so the
   download is refused: `OfflineModeIsEnabled: Cannot reach https://huggingface.co/api/models/...`. On this machine
   they cannot download anyway, because the namespace has no network and the HOME is temporary. **On CI (`pnpm
   test:py` runs the slow tests too) they will error whenever `~/.cache/ao-worker-test-models` holds no tiny model.**
   I did not change the fixture. Turning the switch off inside the test process for a deliberate download is a
   decision for the coordinator or owner, and I could not run it. One way: in `tiny_on_disk`, set
   `huggingface_hub.constants.HF_HUB_OFFLINE` to False with monkeypatch. The same thing in smoke_test is why I stopped
   A4.
2. My first test_api.py run (FR875-7.log, during part A) ran with the default HOME. Its `worker_env` fixture does
   `mkdir(exist_ok=True)` on `/root/.cache/ao-worker-test-models`, a folder that already existed. Nothing was read
   from it. Every later run used a temporary HOME.
3. `is_file()` follows a symbolic link, so a link that points to a real file counts as present. That matches
   `_model_status`, the old `model.bin` check, and the hub cache's own layout of links into blobs. A dangling link and
   a folder count as missing, and both are tested. Sizes are not checked in B1; `_model_status` checks them for the
   screen.
4. B1 checks the pinned file list whatever the revision in `refs/main`. e2e's "e2e-fake" revision still passes,
   because it writes the four files. A hand-made folder for another revision of large-v3 would need the large-v3
   list.
5. The worker-client.ts comment at line 1880 names only FR-872's switch. I left it, as the brief asks.
6. The two worker files name the four switches twice each (the removal loop and the assignments). A reviewer might
   prefer one tuple. I kept literal assignments so that U5's checks for each name apply.

## 8. Where an adversarial reviewer should attack first

1. Section 7, point 1, and the A4 stop. Confirm that HF_HUB_OFFLINE in a process that later downloads on purpose (CI
   slow tests, the smoke test) does break it, and decide what to do.
2. `ao_worker/__init__.py`: the removal loop deletes every spelling, upper case included, before the assignments.
   Check the order, and check Windows, where `os.environ` folds case.
3. The engine: `workerEnv`'s allow-list hides the "set only if absent" fault from the unit tests (section 5). Only the
   `startWorker` tests catch it. Check that no other caller of `withTelemetryOff` exists that the tests miss.
4. `jobs.child_env` callers: any child started without it (I found none) would lack the switches.
5. B1: whether `download_model(local_files_only=True)` can ever return a folder other than the refs/main snapshot,
   and whether the IncompleteSnapshotError path still comes first.
6. U8: whether the child could ever reach `hf_hub_download` without `HF_HUB_OFFLINE=1`. It sets the switch itself
   after `import ao_worker`.
7. Launch check: the one-job helper processes also match `isWorker` and do not carry `AO_WORKER_PORT`. That is FR-872's
   behaviour and I did not change it.

## 9. Places I looked at and left unchanged, with the reason

- `worker-client.ts`: the brief says to change nothing there. It forces all four through `withTelemetryOff`.
- `fake-speech/ao-worker`: it names no switch.
- `ao_worker/one_job.py`: U7 proves it gets the switches through `__init__`.
- `packaging/smoke_test.py`: the brief says not to change it. Its `clean_env` builds the program's environment from
  nothing and FR-872's inheritance test still passes. `ensure_model` is the reason for the A4 stop.
- `build-sidecars.mjs`: A4 stopped (section 3).
- `tools.py` (`_model_status`, `catalogue`, the install path): it already checks every pinned file (section 2).
- `e2e/fixtures.ts`: it already writes the four files for `tiny` and `medium`.
- `apps/library-service/src/routes/transcription.ts` `requireModel`: it checks only `installed`, and the worker's
  refusal covers the rest. Changing it would touch the service, which the brief keeps out of B2.
- `docs/`: not touched.

## Rulings after the build

These follow the coordinator's rulings (task-FR875-rulings.md). One new commit on fr-875-offline: **1d6ec61**, not
pushed, with the same two trailer lines. `git status --short` is empty.

### What changed

- **Ruling 1.** `apps/desktop/scripts/build-sidecars.mjs`: the behaviour is unchanged. The comment above `childEnv`
  now says why the three new switches are not set there:
  - the smoke test's own Python fetches the tiny model from the hub (`ensure_model`);
  - nothing the build starts runs deno or sends the hub's usage requests;
  - the packaged program forces all four itself.

  `scripts/build-sidecars.test.mjs` has a new test, "the build does not switch the hub offline: the smoke test's own
  download of the tiny speech model needs the hub (FR-875 ruling 1)". It pins what exists, so it passed at once. For
  one run I added `HF_HUB_OFFLINE: "1"` to `childEnv`. The new test then failed by assertion (`ERR_ASSERTION`,
  `+ 'HF_HUB_OFFLINE'`), 14 passed and 1 failed (FR875-33.log). I then restored the file.
- **Ruling 2.** `services/media-worker/tests/test_transcribe.py`:
  - `tiny_on_disk` first calls `download_model("tiny", cache_dir, local_files_only=True)` in the test process, which
    stays offline.
  - On a miss, a child Python (`sys.executable -c FETCH_CHILD <models>`, 600 s limit) fetches the model. It does not
    import ao_worker. Its environment comes from `_fetch_env(os.environ)`: HF_HUB_OFFLINE is removed in every
    spelling, and ORT_DISABLE_TELEMETRY and HF_HUB_DISABLE_TELEMETRY are set to "1", any other spelling removed.
  - The test process then looks on disk again. If the model is still missing, the fixture raises RuntimeError: "the
    tiny speech model could not be fetched for the tests; the last lines the child wrote:", followed by up to ten
    lines (exit code or time-out first). That is an error, not a skip.
  - Nothing touches `huggingface_hub.constants` or the test process's own HF_HUB_OFFLINE.

### Tests and mutations

| What | Result | Log |
|---|---|---|
| New `test_fetch_child_is_online_with_both_reporting_switches_on` (empty start; start holding HF_HUB_OFFLINE=1 in two spellings and both switches at "0"), run against a stub helper that returned the environment unchanged | 2 failed by assertion (`assert [] == [('HF_HUB_DIS...EMETRY', '1')]`, `assert ['HF_HUB_OFFL..._hub_offline'] == []`) | FR875-34.log |
| The same, with the helper written | 2 passed | FR875-35.log |
| Mutation: the helper keeps HF_HUB_OFFLINE | caught by assertion (1 case) | FR875-mut-fetch-keeps-offline.log |
| Mutation: the helper does not set ORT_DISABLE_TELEMETRY | caught by assertion (2 cases) | FR875-mut-fetch-drops-ort.log |

### The two real runs

1. **No network, the real tiny model** (log FR875-36.log). I ran the whole of `tests/test_transcribe.py` inside the
   empty network namespace, with a temporary HOME, ORT_DISABLE_TELEMETRY=1 and AO_MODELS_DIR set to my copy
   `r29/FR875-tiny-models` of the coordinator's `COORD-tiny-models`. Result: 46 passed, 2 skipped (the two
   permission tests skip because the run is as root), 0 errors. The four tests `test_transcribes_speech_clip`,
   `test_model_on_disk_loads_without_any_network_contact`,
   `test_damaged_model_on_disk_is_reported_and_not_downloaded` and `test_silence_yields_no_unflagged_segments` all
   PASSED.
   - Part B's file check accepts the model the hub wrote. In that layout the four snapshot files are symbolic links
     into blobs, one of them through a second link, and `is_file()` follows them.
   - The copy was unchanged afterwards (`diff -rq` empty).
2. **The child's fetch path, once, outside the namespace** (log FR875-37.log). I ran only
   `test_transcribes_speech_clip`, with ORT_DISABLE_TELEMETRY=1, a temporary HOME and AO_MODELS_DIR set to a new empty
   folder, `r29/FR875-empty-models`. Result: 1 passed in 8.7 s. The folder now holds `refs/main` = d90ca5fe… (the
   pinned revision) and a snapshot with exactly config.json, model.bin, tokenizer.json and vocabulary.txt. So the
   fetch went through the child, and the offline test process then found the model and transcribed the clip.

### Final runs

All final runs are at head 1d6ec61. The Python runs used the namespace, a temporary HOME and ORT_DISABLE_TELEMETRY=1.

| Run | Result | Log |
|---|---|---|
| tests/test_no_telemetry.py | 65 passed | FR875-38.log |
| tests/test_one_job.py | 59 passed | FR875-39.log |
| tests/test_tools.py | 62 passed | FR875-40.log |
| tests/test_packaging_entry.py | 7 passed | FR875-41.log |
| root `node --test scripts/build-sidecars.test.mjs` | 15 of 15 | FR875-42.log |
| apps/desktop `node --test scripts/launch-check.test.mjs` | 66 of 66 | FR875-43.log |

No failure was only a time-out. No process of mine is left. The coordinator's two items are untouched: the speech
clip and `COORD-tiny-models`. My `FR875-tiny-models`, `FR875-empty-models` and `FR875-home` folders are kept in the
scratch folder.

### What I am unsure of

- The hub also counts `TRANSFORMERS_OFFLINE` as an offline switch (constants.py:194). `_fetch_env` does not remove
  it, because the worker never sets it. A machine that sets it would make the child's fetch fail, and the fixture
  would then error with the child's message rather than skip.
- The fetch child inherits the test process's whole environment except the three names: proxy settings,
  certificate settings, the fake tools' PATH. That is what the real run used.
- The fixture's failure path (child fails or runs out of time) was not run. The ruling asked only for the real fetch
  run and the namespace run.
