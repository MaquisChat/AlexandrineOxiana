# FR-875 / FR-876: adversarial review

Worktree /home/user/AlexandrineOxiana/.claude/worktrees/fr-821, branch fr-875-offline, head 1d6ec61 (base 3f59b18).
Reviewed on 9 December 2026. All logs named below are in
/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29 (written by me, names
starting with `FR875-rev-`).

## Verdict: READY WITH FIXES

I found no way for a process of the worker's family to ask an outside host by itself, and no working model that the
change refuses. Every mutation that breaks the product was caught by an assertion; none was caught only by a time-out.
The findings are all Minor. Two are inside this change and cheap (F1, F2). One is in the packaged program's smoke test,
which this change must not touch; it is for the coordinator (F3).

## Findings

### FR875-F1 (Minor): an empty or broken tokenizer.json passes Part B, and the job then fails as INTERNAL

- Where: services/media-worker/ao_worker/transcribe.py, `_load_model` (lines 135-141). Part B checks that each file is a
  file, not what it holds.
- What happens: the speech library reads tokenizer.json with `tokenizers.Tokenizer.from_file`. For an empty file or a
  file that is not JSON it raises a plain `Exception`. `_load_model` catches only `ValueError`, `OSError` and
  `RuntimeError`, so `jobs.execute` reports the job as `INTERNAL` with the text "Exception in audio.transcribe". That is
  not a sentence a person can act on. Nothing is sent anywhere: the network is not involved. An empty config.json, an
  empty model.bin and a truncated model.bin give the readable "could not be loaded; remove it and install it again"
  instead. An empty vocabulary.txt loads.
- The screen does not offer such a model (its size check says "not usable"), so a person reaches this only through a
  path that skips the picker (the command line, or a model damaged after the list was read). This was already so before
  the change; Part B makes tokenizer.json a file the worker relies on, so it is the place to close it.
- Shown by: probe /tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29/FR875-rev-probe4.py,
  run inside the empty network namespace; log FR875-rev-17.log (rows "empty-tokenizer" and "garbage-tokenizer":
  `UNCAUGHT builtins.Exception -> INTERNAL 'Exception in audio.transcribe'`).
- Proposed fix: in `_load_model`, after the `ValueError` branch, catch any other `Exception` from building the model and
  raise the existing `MODEL_UNAVAILABLE` "the {name} model on disk could not be loaded; remove it and install it again
  from the Optional tools screen". Test first: a tiny folder whose tokenizer.json is empty must fail with that code and
  sentence.

### FR875-F2 (Minor): the engine's "set only if absent" fault is caught only through a started worker

- Where: packages/library/src/job-process.ts `withTelemetryOff`; tests in src/worker-env.test.ts and
  src/fr828-own-process.test.ts.
- What I saw: with "set only if absent" (mutation engine-ifabsent) or with the removal of other spellings dropped
  (engine-nospelling), only the two started-worker tests in worker-env.test.ts fail (by assertion). fr828-own-process.test.ts
  stays 71 of 71, because `jobProcessEnv`'s allow-list never copies these names, so a fault in `withTelemetryOff` cannot
  show there. The builder said this; I confirm it.
- Weight: Minor. The fault is caught, by assertion, without a time-out. But the catch depends on a test that starts a
  process, for a pure function.
- Proposed fix: one direct unit test of `withTelemetryOff`: given `{ORT_DISABLE_TELEMETRY: "0", hf_hub_offline: "0",
  Hf_Hub_Disable_Telemetry: "false", DENO_NO_UPDATE_CHECK: "0", OTHER: "x"}`, it returns exactly the four names at "1",
  in one spelling each, plus OTHER.

### FR875-F3 (Minor; outside this change): the smoke test's model check knows only model.bin

- Where: services/media-worker/packaging/smoke_test.py `ensure_model` (lines 1129-1149). Not changed by this work, and
  it must not be changed in it.
- What could happen: `ensure_model` treats the cached tiny model as present when `model.bin` is there. The packaged
  worker now refuses a folder that lacks any pinned file. A CI model cache (key `ao-worker-smoke-models-tiny-v1`) holding
  a partial tiny folder would therefore turn the transcription and one-job checks red with MODEL_UNAVAILABLE, where the
  test used to complete the folder. That is unlikely: the cache is saved only after a successful job, and the hub
  layout with its tree record makes `local_files_only` refuse a partial snapshot (see attack point 4). Nothing is sent
  anywhere either way.
- Proposed fix (a separate task): `ensure_model` checks the same list as the worker (`MODEL_PINS["tiny"]`, or the four
  names), and downloads again when any file is missing.

### Notes that are not findings

- `packages/library/src/worker-client.ts` line 1880: the comment above `workerEnv` still names only FR-872's switch. The
  builder's brief asked him to leave it. The code forces all four.
- `e2e/fixtures.ts` `installSpeechModel(name)` writes the four files of tiny and medium for any name. Today the e2e
  tests use only tiny and medium. A future large-v3 e2e test would be refused by Part B (large-v3 also needs
  preprocessor_config.json and vocabulary.json).
- When the fixture `tiny_on_disk` returns a partial folder, the test fails by assertion, but pytest shortens the job
  in the message (`{'id': ..., 'status': 'failed', ...}`). The reason is in the captured log: "the tiny speech model on
  disk has no tokenizer.json; not downloading" (FR875-rev-16.log). Clear enough for a developer.

## The ten attack points

### 1. A process without the switches: held

- Every `subprocess.run` / `Popen` in services/media-worker/ao_worker gets `child_env()`:
  - download.py:355 (`tool_version`) and download.py:390 (`yt-dlp --update-to`, only on the person's update);
  - tools.py:178-181 (`run_version`, also used for the deno, yt-dlp, gallery-dl, ffmpeg and tesseract probes during
    an install) and tools.py:280-282 (`tesseract --list-langs`);
  - video_proxy.py:47-49;
  - `JobContext.popen` (jobs.py:147-158) for download.py:602, ocr.py:74 and video_proxy.py:113.
- `JobContext.popen` adds `extra_env` after `child_env`. The only producers are gallery-dl's `PYTHONPATH` and
  `AO_GALLERYDL_LIB` (tools.py:150-152) and OCR's `PATH` and `TESSDATA_PREFIX` (ocr.py:56-59); none names a switch. No
  caller passes `env=` to `popen`, so `kw.setdefault("env", env)` is never bypassed.
- `kill_tree`'s `taskkill` (Windows only) inherits the worker's own environment, which holds the four switches.
- Engine side: the only spawns of the worker's program are `startWorker` (worker-client.ts:1896, env
  `withTelemetryOff({...workerEnv(process.env), ...opts.env, ...})`, and `workerEnv` itself ends in `withTelemetryOff`)
  and the one-job launcher (job-process.ts:240, env `jobProcessEnv`, which ends in `withTelemetryOff`). The other
  spawns in packages/library and apps/library-service (`location.ts`, `capture/disk.ts`, `import/watch-local.ts`,
  `keep-awake.ts`, `citation/sandbox.ts`) start system programs or Node workers, not the media worker. apps/cli starts
  the worker only through `media-worker.ts` → `startWorker`. The desktop shell (apps/desktop/src-tauri, read only)
  starts the service with `env_clear` + an allow-list, not the worker.
- Three extra mutations confirm that a bypass would be seen: `jobProcessEnv` without `withTelemetryOff`, `startWorker`
  without it and `workerEnv` without it are each caught by assertion.

### 2. Order: held

- `ao_worker/__init__.py`: a docstring and `import os`, then the removal loop and the four assignments. `entry.py`:
  `from __future__`, `import os`, then the same. `python -m ao_worker.<module>` and `python -m ao_worker.one_job` run the
  package's `__init__` first. `ao-worker --one-job` runs entry.py first.
- The environment's only `.pth` file (`__editable__.ao_worker-0.1.0.pth`) installs a path finder and imports nothing
  else. The venv does not include the system site packages. I found no `sitecustomize`.
- huggingface_hub reads `HF_HUB_OFFLINE` once, in `constants.py:194`. A plain `import huggingface_hub` is lazy and does
  not read it; `import huggingface_hub.constants`, `faster_whisper` or `tokenizers.from_pretrained` does. My mutation
  "import huggingface_hub.constants before the switch" was caught by U8 (behaviour) and U5 (text).
- The removal loop builds its list first and deletes after, so it never changes `os.environ` while iterating over it.
  On Windows (read only) `os.environ` keeps its keys in upper case, so the loop finds the one key and deletes it; the
  assignments then write it again.
- Not checked: PyInstaller's runtime hooks (PyInstaller is not installed here). I know of no runtime hook that imports
  the hub, tokenizers, faster_whisper or onnxruntime.

### 3. Does the switch do what its name says, here? Held, with the installed versions

Versions here: faster-whisper 1.2.1, tokenizers 0.23.3, huggingface_hub 2.6.0, httpx2 2.18.1. In tokenizers 0.23.3,
`Tokenizer.from_pretrained` calls Python's `huggingface_hub.hf_hub_download` (its binary holds the strings
`huggingface_hub` and `hf_hub_download` and no network library of its own), so the hub's switch applies.

Probe: FR875-rev-probe3.py, a child Python inside the empty network namespace, under `strace -f -e trace=connect`. It
records and refuses every `socket.getaddrinfo`, `socket.connect` and `httpx2.Client.send`. It removes the proxy
variables in the child so that the real host would show. It loads a tiny model folder whose snapshot has no
tokenizer.json, through the real `transcribe._load_model`. Part B's check is switched off inside the child (the
probe narrows `MODEL_PINS["tiny"]` to model.bin in memory); no product file was edited.

- First run (log FR875-rev-13a.log): the hub-written copy still had its tree record (`trees/<rev>.json`). The hub
  itself refused, before faster-whisper: `IncompleteSnapshotError ... 1 file(s) are missing (tokenizer.json)`. That is
  a third line of defence for folders the hub wrote, not for folders the app's own install writes (it writes no tree
  record). For the remaining runs I removed the tree record from my copy.
- (a) Switch on, Part B off (FR875-rev-14a.log): faster-whisper fell back to `from_pretrained("openai/whisper-tiny")`.
  The hub built `HEAD https://huggingface.co/openai/whisper-tiny/resolve/main/tokenizer.json` and refused it inside its
  own client with `OfflineModeIsEnabled`. No `getaddrinfo`, no `connect` (strace recorded no connect call). The job
  got MODEL_UNAVAILABLE "could not be loaded; remove it and install it again".
- (b) Part B on, switch removed before the hub was first imported (FR875-rev-14b.log): refused by Part B with the
  existing sentence. Nothing at all was recorded: the speech library was never reached.
- (c) Control, both off (FR875-rev-14c.log): seven `getaddrinfo("huggingface.co", 443)` attempts (the hub's retries),
  each refused by the guard. So the guard does see an attempt, and each line of defence alone stops it.

### 4. Part B's check: held, with F1

- Other ways to the speech library: `WhisperModel` and `download_model` are used only in transcribe.py, through
  `_load_model` → `model_path`. The one-job helper runs `transcribe.run`, the same path. A model kept in memory already
  holds its tokenizer, so a folder damaged later causes no hub call.
- Model names: `app.validate_job` (used by the API and by one_job.py) accepts only `transcribe.MODELS`, and
  tests/test_tools.py:918-919 pin that `MODELS` and `MODEL_PINS` hold the same names. "base", a repository id or a path
  are refused with a 400 before `model_path`. A direct call with another name fails earlier at `_MODELS[name]`
  (unchanged code).
- What it accepts and refuses (FR875-rev-17.log, hand-written layouts as the app's install writes them, no tree
  record):

  | Folder | Worker |
  |---|---|
  | complete | loads |
  | tokenizer.json is a link to a file outside the models folder | loads (the person's own folder; nothing opens) |
  | tokenizer.json is a folder | MODEL_UNAVAILABLE, "incomplete or damaged" |
  | refs/main names another revision that holds the four files | loads |
  | no refs/main | MODEL_UNAVAILABLE, "could not be read" |
  | an extra preprocessor_config.json | loads |
  | empty or truncated model.bin, empty config.json | MODEL_UNAVAILABLE, "could not be loaded" |
  | empty vocabulary.txt | loads |
  | empty or non-JSON tokenizer.json | INTERNAL, "Exception in audio.transcribe" (F1) |

- The worker does not check sizes. That opens nothing: a wrong size gives a load failure or, for tokenizer.json, F1.
  No network.
- The real hub layout: tests/test_transcribe.py with my copy of the coordinator's tiny model, inside the namespace:
  46 passed, 2 skipped (root ignores permissions), 0 errors (FR875-rev-2.log). The four real-model tests passed.

### 5. The screen and the service: held

- `_model_status` offers a model only when every pinned file is a file and, at the pinned revision, has its size. Probe
  FR875-rev-probe5.py (log FR875-rev-18.log) set the screen's verdict beside the worker's for 14 folders. There is no
  folder that the screen offers and the worker refuses. The opposite happens for size faults (empty files, a truncated
  model.bin): the screen says "not usable" and the worker would accept the folder and then fail to load it. The service's
  `requireModel` checks only `installed`, so such a job reaches the worker and fails there with MODEL_UNAVAILABLE (or
  INTERNAL for F1). No network.
- Installing again over an incomplete folder was run, not only read: a probe test (tests/zz-FR875-rev-reinstall.py,
  removed right after, with its .pyc) installed a fake tiny model from a local server, removed tokenizer.json, and then
  ran `install` and, in a second case, `update`. Both times the catalogue first said installed and not usable, and the
  worker refused with the existing sentence. The second install or update then ended `done`, after which the catalogue
  said usable, `model_path` returned the snapshot with tokenizer.json, and no network attempt was made. 2 passed
  (FR875-rev-19.log).

### 6. Deno: held by reading; not run

- yt-dlp is started through `JobContext.popen` → `child_env`, which sets `DENO_NO_UPDATE_CHECK=1`. yt-dlp is told the
  runtime only by `--js-runtimes deno:<path>` (download.py:447-449); the worker builds no second environment for the
  JavaScript runtime. `deno --version` (tools.py:232) runs through `run_version` → `child_env`. test_api's yt-dlp test
  checks the name in the fake yt-dlp's environment.
- Not checked: whether yt-dlp passes its own environment on to deno unchanged, and whether deno 2.9.8 checks for
  updates when its output is not a terminal. Neither program is installed here.

### 7. The engine and the launch check: held, with F2

- `withTelemetryOff` callers: `workerEnv`, `startWorker` and `jobProcessEnv`. No other code builds a worker
  environment.
- "Set only if absent": confirmed that only the started-worker tests catch it (F2).
- Launch check: a one-job helper matches `isWorker` (/ao[-_]worker/) and has no `AO_WORKER_PORT`, so the check would
  report "could not check: the worker (pid)'s environment as read lacks AO_WORKER_PORT". It would also report its
  `TMPDIR`, `AO_MODELS_DIR` and similar names as off the allow-list. That is FR-872's behaviour; this change only adds
  three names already present. It is not reachable today: launch-check.mjs starts no transcription (no transcribe or
  one-job request in it), and desktop-macos.yml (lines 289 and 306) only runs it against the debug and release apps.

### 8. The packaged program's own smoke test: no check made red by the forced switch (judgement; not run)

I read services/media-worker/packaging/smoke_test.py:

- `ensure_model` runs in the smoke test's own Python, which does not import ao_worker. build-sidecars.mjs keeps
  `HF_HUB_OFFLINE` out of its environment (ruling 1, pinned by a test). So the download still works.
- The self-check (`--self-check`) imports libraries and reads local files only, so the switch changes nothing.
- Run 1 (no tools) has no model; its expected failures are unchanged.
- Run 2 and one-job (a)-(d) use the tiny model that `ensure_model` writes with all four files. The worker's
  `local_files_only` lookup works with the hub offline, and Part B finds the four files.
- The telemetry control runs onnxruntime alone with `control_env`, which is built from nothing and untouched.
- The proxy sentinel's "no request" checks can only see fewer requests now.
- No check compares the names in the program's environment.
- The one weak spot is F3 (a partial cached model).

Caveat: the arm64 Mac pin set uses huggingface_hub 2.4.0 and httpx2 2.16.2, not the 2.6.0 and 2.18.1 that the probes
used. I could not run those versions.

### 9. The fixture of ruling 2: held

- Failure path, run once inside the empty namespace with my own empty models folder (FR875-rev-15.log): the fixture
  failed after about one second (setup 0.78 s, whole run 1.05 s). It did not hang. The message was "RuntimeError: the
  tiny speech model could not be fetched for the tests; the last lines the child wrote: (the child ended with exit
  code 1) ... LocalEntryNotFoundError: Got: ConnectError: [Errno 111] Connection refused ...". The child went to the
  inherited proxy address on loopback, where nothing listens. The folder stayed empty.
- A partial folder without a tree record is returned as "on disk"; the test then fails by assertion, and the captured
  log names the missing file (FR875-rev-16.log; see the notes). With a tree record, the hub refuses the partial
  folder, so the fixture fetches.
- The child inherits proxy and certificate settings, which is what the fetch needs. `TRANSFORMERS_OFFLINE` is not
  removed; if a machine set it, the child would fail with the hub's offline message, which the fixture shows. The
  failure is clear, so there is nothing to fix.

### 10. The tests: held

See the mutation table. Every product mutation was caught by assertion. The mutations not caught change nothing that
matters.

## Test runs at head 1d6ec61 (mine)

All Python runs: inside the empty network namespace, `ORT_DISABLE_TELEMETRY=1`, `HOME=r29/FR875-rev-home`,
`nice -n 10`.

| Run | Result | Log |
|---|---|---|
| tests/test_no_telemetry.py | 65 passed (78 s) | FR875-rev-1.log |
| tests/test_transcribe.py (AO_MODELS_DIR = my copy of COORD-tiny-models) | 46 passed, 2 skipped, 0 errors | FR875-rev-2.log |
| tests/test_one_job.py | 59 passed | FR875-rev-3.log |
| tests/test_tools.py | 62 passed | FR875-rev-4.log |
| tests/test_packaging_entry.py | 7 passed | FR875-rev-5.log |
| tests/test_api.py | 40 passed | FR875-rev-6.log |
| tests/test_transcribe_cancel.py | 11 passed | FR875-rev-7.log |
| src/worker-env.test.ts | 7 passed (outside the namespace, default HOME: FR875-rev-8.log); 7 passed again inside the namespace with the temporary HOME | FR875-rev-21.log |
| src/fr828-own-process.test.ts | 71 passed (outside, default HOME: FR875-rev-9.log); 71 passed again inside the namespace with the temporary HOME | FR875-rev-20.log |
| packages/library typecheck | exit 0 | FR875-rev-10.log |
| root `node --test scripts/build-sidecars.test.mjs` | 15 of 15 | FR875-rev-11.log |
| apps/desktop `node --test scripts/launch-check.test.mjs` | 66 of 66 | FR875-rev-12.log |

Disclosure: I ran the first two vitest runs with the brief's TypeScript command, which has no namespace and no
temporary HOME. fr828's K20 starts the media worker's venv Python, with the fake speech library and all four switches
forced. When I saw that, I ran both files again inside the namespace with the temporary HOME, and all later vitest
runs (the mutations) went that way too. The two node --test runs used the default HOME, as the brief's command shows.
They start no worker Python.

Probes (all inside the namespace, temporary HOME): FR875-rev-13a/14a/14b/14c (point 3), FR875-rev-15 and -16 (point 9),
FR875-rev-17 and -18 (points 4 and 5), FR875-rev-19 (reinstall, point 5).

No failure was only a time-out, so nothing needed a second run.

## Mutation table

Driver: r29/FR875-rev-mut.py. Each mutation: one exact text change, the test files run one after the other, `git
checkout -- <file>`, `git status --short` empty after each (checked by the driver; every run printed "clean"). Logs:
`FR875-rev-mut-<id>-<n>.log`.

| Mutation | Caught by | How |
|---|---|---|
| init: no HF_HUB_OFFLINE | U7 (6), U8, U5 (2): 9 failed | assertion |
| init: no HF_HUB_DISABLE_TELEMETRY | U7 (6), U8, U5 (2): 9 | assertion |
| init: no DENO_NO_UPDATE_CHECK | U7 (6), U5 (2): 8 | assertion |
| init: set only if absent (other spellings removed, the upper-case one kept, setdefault) | U1 zero/false, U7 zero/other (4), U5 (8): 14 | assertion |
| init: removal of other spellings dropped | U7 "other spellings" (2) | assertion |
| init: `import sys` before HF_HUB_OFFLINE | NOT caught: same effect. U5 allows os and sys on purpose, and sys loads nothing | - |
| init: `import json` before HF_HUB_OFFLINE | U5 (3) | assertion |
| init: `import huggingface_hub` before HF_HUB_OFFLINE | U5 (3) only. The hub's import is lazy and reads no switch, so the behaviour is unchanged (log overwritten by the next variant) | assertion |
| init: `import huggingface_hub.constants` before HF_HUB_OFFLINE | U8 (behaviour) + U5 (3) | assertion |
| entry: no HF_HUB_OFFLINE / no HF_HUB_DISABLE_TELEMETRY / no DENO_NO_UPDATE_CHECK | U7 entry.py (3) + U5 (2): 5 each | assertion |
| entry: set only if absent | U7 (2), U2 self-check zero, U5 (8): 11 | assertion |
| entry: removal of other spellings dropped | U7 "other spellings" entry.py (1) | assertion |
| entry: HF_HUB_OFFLINE moved after `import sys` (after `import multiprocessing`) | U5 (1) | assertion |
| child_env: no HF_HUB_OFFLINE / no HF_HUB_DISABLE_TELEMETRY / no DENO_NO_UPDATE_CHECK | test_api every-switch (3) + real fake yt-dlp env test: 4 each | assertion |
| child_env: set only if absent | test_api FR-872 zero/false (2) + every-switch zero/false (2) | assertion |
| child_env: removal of other spellings dropped | the same 4 | assertion |
| withTelemetryOff: no HF_HUB_OFFLINE / no HF_HUB_DISABLE_TELEMETRY / no DENO_NO_UPDATE_CHECK | worker-env 4 + fr828 3, each | assertion |
| withTelemetryOff: set only if absent | worker-env started-worker tests (2) only; fr828 71/71 (F2) | assertion |
| withTelemetryOff: removal of other spellings dropped | worker-env started-worker tests (2) only (F2) | assertion |
| jobProcessEnv without withTelemetryOff (own) | fr828 (5) | assertion |
| startWorker without withTelemetryOff (own) | worker-env started-worker tests (2) | assertion |
| workerEnv without withTelemetryOff (own) | worker-env (4) | assertion |
| launch check: HF_HUB_DISABLE_TELEMETRY not required | FR-875/FR-876 subtest | ERR_ASSERTION |
| launch check: DENO_NO_UPDATE_CHECK not required | FR-875/FR-876 subtest | ERR_ASSERTION |
| launch check: HF_HUB_OFFLINE not on HELPER_NAMES | FR-875/FR-876 subtest | ERR_ASSERTION |
| Part B narrowed to model.bin | 24 incomplete-folder cases + model_path test: 25 | assertion |
| Part B moved after the loader's call | 27 incomplete-folder cases + model_path test: 28 | assertion |
| Part B with exists() instead of is_file() | the 9 "a folder" cases | assertion |
| Part B skips the last pinned file (own) | 9 vocabulary cases | assertion |
| Part B's sentence changed (own) | 28 (the exact sentence is pinned) | assertion |
| fixture helper keeps HF_HUB_OFFLINE | test_fetch_child... [offline-and-switches-off] | assertion |
| build script adds HF_HUB_OFFLINE | build-sidecars "does not switch the hub offline" | ERR_ASSERTION |

Mutations not caught, or caught only by a time-out: none that changes behaviour. Two mutations were not caught by
behaviour, and neither has any effect: `import sys` before a switch, which is allowed by design, and a plain lazy
`import huggingface_hub`, which only U5 sees.

## What I could not check

- A Mac, and the arm64 Mac pin set (huggingface_hub 2.4.0, httpx2 2.16.2). My probes ran with 2.6.0 and 2.18.1.
- Windows: read only. The removal loops look right there.
- The packaged program and its smoke test: no build, so they were not run. PyInstaller's runtime hooks were not seen
  (PyInstaller is not installed here).
- deno and yt-dlp: not installed. I could not see whether yt-dlp passes its environment on to deno, or whether deno
  checks for updates without a terminal.
- The fixture's real fetch: not run (no network, as ruled).

## Questions for the coordinator

1. F1: should the fixer close the INTERNAL path in `_load_model` in this change (my advice), or leave it as it was?
2. F3: should `smoke_test.ensure_model` check the full file list in a separate task, before the next Mac build with a
   cold model cache?
3. Should a later task confirm the FR-875 path (point 3) with the arm64 pin set's huggingface_hub 2.4.0?

## State at the end

- Worktree: `git status --short` empty (also with `--ignored`, no FR875 file); HEAD 1d6ec61. Nothing was committed,
  pushed or stashed. No product file is changed. The one probe test file and its .pyc were removed by exact name right
  after their run.
- Scratch folder: I removed my model copies (FR875-rev-tiny-models, FR875-rev-notok-models, FR875-rev-cases), the
  empty strace files and a timing file, each by exact name. Before that I checked that my tiny copy was still identical
  to the coordinator's (`diff -rq` empty). COORD-tiny-models and the speech clip are untouched. My logs, the three
  probe scripts, the mutation driver, FR875-rev-home and the empty FR875-rev-empty-models are kept.
- No process of mine is left running.
