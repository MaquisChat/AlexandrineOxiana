# FR-875 / FR-876: second look at the fix round

## Verdict: READY

Worktree /home/user/AlexandrineOxiana/.claude/worktrees/fr-821, branch fr-875-offline, head b2d65c7. The fix round is
`1d6ec61..b2d65c7`: one commit, four files. Reviewed on 9 December 2026. All logs are in
/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29 under names starting
`FR875-look-`.

Every ruling was built as ruled. I found nothing Critical and nothing Important. The four findings are Minor. Two of
them are in product code and come from the ruled shape of the branch itself (a broad `except Exception`). Two are gaps
in the tests or in the fixer's report. I recommend shipping as is. The points are written down for later.

Start check: HEAD b2d65c7, branch fr-875-offline, `status --short` empty. The committed lines are the same as the
fixer's saved diff (FR875-fix-change.diff, compared line by line, FR875-look-15.log).

## Ruled points

| Ruling | Built | Where |
|---|---|---|
| F1 product: one more branch `except Exception`, after `ValueError` and `(OSError, RuntimeError)`, same `JobError` (MODEL_UNAVAILABLE, existing sentence, type name as detail), no `tool`, nothing in `model_path` | as ruled | services/media-worker/ao_worker/transcribe.py:142-143. The two older branches are unchanged at 138-141. `model_path` (59-123) is unchanged. |
| F1 test (a): stand-in loader, plain Exception gives MODEL_UNAVAILABLE plus the sentence; ValueError still gives INVALID_PARAMS; model cache left as expected | as ruled | tests/test_transcribe.py:402-425 (`test_any_other_loader_failure_is_could_not_be_loaded`, 2 cases). `_model_cache` is replaced through monkeypatch and checked to be `{}`. |
| F1 test (b): real library, a copy of the real tiny model, `tokenizer.json` empty or not JSON, `AO_MODELS_DIR` set to the copy | as ruled | tests/test_transcribe.py:428-466 (`_tiny_copy_with_tokenizer` and `test_real_model_with_a_broken_tokenizer_is_could_not_be_loaded`, 2 cases) |
| F2: one direct unit test of `withTelemetryOff`, the whole object compared, input not changed | as ruled | packages/library/src/worker-env.test.ts:5 (import) and 16-29 |
| F3: smoke_test.py not touched | held | no file under packaging/ is in the diff |
| N1: the comment above `workerEnv` names the four switches | as ruled | packages/library/src/worker-client.ts:1879-1880 (comment only) |
| N2: nothing | held | nothing in e2e/, apps/ or packages/ui |

Files the round touches: the four named above, and no others. String literals added to product code: none that are
new. The new branch's f-string is the same text as its neighbour's on line 141. The other additions are a Python
comment and a TypeScript comment. No sentence a person sees is new or changed.

## Findings

### FR875-L1 (Minor, product code, latent): the new branch would also turn a `JobError` or a `JobCancelled` raised inside the `try` into "install it again"

- What is wrong: `JobError` and `JobCancelled` both derive from `Exception` (jobs.py:61 and 81). So `except Exception`
  catches them if they are raised inside the `try` and re-raises them as MODEL_UNAVAILABLE "could not be loaded;
  remove it and install it again".
- Evidence: the stand-in probe FR875-look-probe.py, run through `jobs.execute(transcribe.run)`. At head
  (FR875-look-11.log), a stand-in loader that raises `JobError("TOOL_NOT_INSTALLED", ..., tool=...)` gives MODEL_UNAVAILABLE
  with detail "JobError". A bare `JobCancelled` gives MODEL_UNAVAILABLE with detail "JobCancelled". With the branch
  removed (FR875-look-12.log), the first stays TOOL_NOT_INSTALLED with its tool, and the second gives "cancelled".
- Why it is only Minor and latent: today only `WhisperModel(...)` is inside the `try`, and the speech library knows
  neither class. `model_path` and every `ctx.check_cancelled()` are outside it. A real cancel during a load sets
  `cancel_event`. It never raises inside the constructor. `execute` then maps any JobError or Exception to "cancelled".
  That is so at head and before (rows "+cancel" in both logs: "cancelled"). A one-job process is killed instead.
  The fixer noted this himself. The review's "Part B moved after the loader's call" mutant shows how it could happen
  in future.
- What a fix would do (not ruled; only if the coordinator wants it): put `except JobError: raise` as the first branch.
  Alternatively, keep the `try` around the constructor alone and pin that with a test. The test would be a stand-in that
  raises `JobError` and must come out unchanged.

### FR875-L2 (Minor, product code, accepted by the ruling): failures that are not about the model now read "remove it and install it again"

- What is wrong: some exceptions say nothing about the files. A `MemoryError`, a `TypeError` (for example a speech
  library whose arguments changed after an update) and an `ImportError` raised inside the constructor now give
  MODEL_UNAVAILABLE "could not be loaded; remove it and install it again from the Optional tools screen". Before, they
  gave INTERNAL "<Type> in audio.transcribe".
- Evidence: FR875-look-11.log (head) compared with FR875-look-12.log (branch removed), rows MemoryError, TypeError and
  ImportError.
- Weight: reinstalling does not help in those cases. But the old text did not help either. The `detail` field keeps the
  type name for a developer. The neighbouring branch already does the same for `RuntimeError`, which covers the speech
  engine's own out-of-memory error. `KeyboardInterrupt` and `SystemExit` are not caught: they escape `execute` as
  before (both logs). The ruling asked for this exact shape, so I do not ask for a change.

### FR875-L3 (Minor, tests): two properties of the new branch are not pinned

- `except Exception` changed to `except BaseException` is NOT caught (FR875-look-mut-own-baseexception-1.log: 50 passed).
  With that change, a KeyboardInterrupt or SystemExit during a load would become a failed job instead of ending the
  process.
- The branch with `None` instead of the type name as detail is NOT caught (FR875-look-mut-own-no-detail-1.log). Its
  neighbour's detail is not pinned either.
- A fix would add one stand-in case that raises `KeyboardInterrupt` and must escape, and one that compares `err.detail`
  with the type's name. This is tests only. I do not think either is needed before the merge.

### FR875-L4 (Minor, tests and report): the real-library test copies the whole models folder, not the model's folder as the fix report says

- `_tiny_copy_with_tokenizer` copies `snapshot.parents[2]`, which is the whole `AO_MODELS_DIR`, not
  `models--Systran--faster-whisper-tiny`. The fix report says the latter (fix report, "F1(b)" section). The code is
  right to do this. With huggingface_hub 2.6, model.bin's blob is a link to a shared store at the folder's top level
  (`blobs/95/...`), so copying only the model's folder would break the link. Every link is relative, so all of them
  resolve inside the copy.
- Cost: the test copies everything in `AO_MODELS_DIR`, and it does so twice (two cases). With the tests' own folder
  that is the 75 MB tiny model. A developer who points `AO_MODELS_DIR` at a folder that also holds large-v3 would copy
  gigabytes per run. Pytest removed the copies of passing runs here. A fix (tests only, optional) would copy only
  `models--Systran--faster-whisper-tiny` plus the shared `blobs/` store, or the blobs that the model's links point to.

## Point 2: the new branch

### (a) What it now catches that it should not turn into "install it again"

| Raised inside the `try` | Before (branch removed, FR875-look-12) | Now (head, FR875-look-11) | Right? |
|---|---|---|---|
| a real cancel during the load | `cancel_event` set, nothing raised; any failure becomes "cancelled" | the same: "cancelled" | yes |
| `JobCancelled` (cannot happen today: only `check_cancelled`, outside the `try`, raises it) | cancelled | failed, MODEL_UNAVAILABLE, detail JobCancelled | wrong but unreachable (L1) |
| `JobError` (cannot happen today) | passed through unchanged, with `tool` | MODEL_UNAVAILABLE, detail JobError, `tool` lost | wrong but unreachable (L1) |
| `MemoryError` | INTERNAL "MemoryError in audio.transcribe" | MODEL_UNAVAILABLE, "install it again" | debatable (L2); RuntimeError already does this |
| `TypeError`, `ImportError` from the constructor | INTERNAL | MODEL_UNAVAILABLE | debatable (L2) |
| `KeyboardInterrupt`, `SystemExit` | escape | escape (not caught: BaseException) | yes |
| the speech library cannot be imported | `from faster_whisper import WhisperModel` is at transcribe.py:128, OUTSIDE the `try`: ModuleNotFoundError, INTERNAL | the same (probe "importfail", FR875-look-11.log) | yes |
| empty or non-JSON tokenizer.json (the target) | INTERNAL "Exception in audio.transcribe" | MODEL_UNAVAILABLE "could not be loaded; remove it and install it again" | yes |

### (b) The model cache after a failure

`_model_cache.clear()` runs before the `try`. A failing constructor never assigns to `_model_cache[key]`, so there is no
half entry. The real library (FR875-look-9.log, six runs): after the broken load the cache is `[]`. After the tokenizer
is mended in the copy, the next `_load_model` loads `WhisperModel` and the cache holds `("tiny", "int8")` alone. The
stand-in test's `assert transcribe._model_cache == {}` catches a planted half entry (mutation own-half-cache: 2 cases
fail by assertion, `{('tiny', 'int8'): None} == {}`).

### (c) The fields

The new branch sends the same fields as its neighbour: code MODEL_UNAVAILABLE, the same sentence, detail = the type's
name, no `tool`. The whole job's error (FR875-look-9.log): `{"code": "MODEL_UNAVAILABLE", "message": "the tiny model on
disk could not be loaded; remove it and install it again from the Optional tools screen", "detail": "Exception"}`.
Only the code decides what happens next:

- The screen's TranscriptViewer.tsx:109-110 and api/capture.ts:260 choose their text from the code alone, and that text
  points to the Optional tools screen.
- The engine's `workerError` (worker-client.ts:241) makes a `WorkerToolError` only when `tool` is set. The service
  then reads `tool` only for TOOL_NOT_INSTALLED (errors.ts:236 and transcription-list.ts:294-297).

So a MODEL_UNAVAILABLE without `tool` reaches the same text as one with it. The person is led to the right place.

### (d) Can the new branch hide a network attempt? No

In faster_whisper (transcribe.py:700-708 of the installed library), `tokenizer.json` is opened with
`Tokenizer.from_file` when it is a file. The hub fallback (`from_pretrained`) is reached only when there is no file.
I ran it inside the empty namespace with FR875-look-probe.py. The probe records and refuses every `getaddrinfo`,
`connect` and `httpx2` send, and the proxy variables are removed. Six runs (FR875-look-9.log):

- empty and non-JSON tokenizer;
- the switch on, and the switch removed before the hub was first imported (`hub_offline_constant` false);
- the copy with the hub's tree record, and the copy without it.

In every run there were zero calls. The tokenizers library raised a plain `Exception` ("EOF while parsing a value at
line 1 column 0" or "expected ident at line 1 column 2"), and the job ended MODEL_UNAVAILABLE.

The control run (FR875-look-10.log) used no tokenizer.json, Part B narrowed to model.bin in memory and the switch off.
The guard recorded 21 `getaddrinfo` attempts for `HEAD https://huggingface.co/openai/whisper-tiny/resolve/main/tokenizer.json`.
That shows the guard does see an attempt.

## Point 3: the tests

- (a) With the new branch removed, the plain-exception case and both real-library cases fail by assertion ("... was
  answered with Exception(...), not a JobError"). With the branch moved first, value-error-still-first fails by
  assertion. Logs: FR875-look-mut-f1-removed-1.log and FR875-look-mut-f1-first-1.log.
- (b) The real-library test:
  - The fixture's folder is never written. The copy is made with `symlinks=True`, and all links are relative, so they
    point inside the copy. The copy's `tokenizer.json` link is removed before the plain file is written, so nothing is
    written through a link. My fixture folder (FR875-look-tiny-models) was still identical to COORD-tiny-models after
    every run (`diff -rq --no-dereference`, checked after the mutations and after the last run).
  - `AO_MODELS_DIR` really is the copy. With the test's own `setenv` removed (mutation test-no-copy-env), both cases fail
    by assertion ("answered with None"): the good fixture model then loads.
  - The test still reaches the tokenizer with the tree record in the copy (FR875-look-9.log, runs on
    FR875-look-broken-models, which keeps `trees/<rev>.json`).
  - With no model on disk, inside the namespace, both cases end in ERROR, not a skip or a pass: "RuntimeError: the
    tiny speech model could not be fetched for the tests" (FR875-look-13.log). This is the same as the file's other
    real-model tests.
- (c) `_load_model` imports `WhisperModel` from the module at call time (transcribe.py:128), so the monkeypatched
  attribute is used. That is proven by the stand-in case passing at head and failing with the branch removed.
- (d) The F2 test: engine-ifabsent and engine-nospelling each fail the new `withTelemetryOff` test by assertion (and
  the two started-worker tests, as before).

## Mutation table

Driver: r29/FR875-look-mut.py. Each mutation is one exact text change. The named file was run, then
`git checkout -- <file>`, and `status --short` was empty after each run (every run printed "clean"). Logs:
`FR875-look-mut-<id>-1.log`. No failure was a time-out, so nothing needed a second run.

| Mutation | Caught by | How |
|---|---|---|
| init: no HF_HUB_OFFLINE | test_no_telemetry: 9 failed | assertion |
| entry: set only if absent | test_no_telemetry: 11 failed | assertion |
| child_env: removal of other spellings dropped | test_api: 4 failed | assertion |
| Part B narrowed to model.bin | test_transcribe: 25 failed | assertion |
| Part B moved after the loader's call | test_transcribe: 28 failed | assertion |
| jobProcessEnv without withTelemetryOff | fr828: 5 failed | assertion |
| engine: set only if absent (F2) | new withTelemetryOff test + 2 started-worker tests | assertion |
| engine: removal of other spellings dropped (F2) | new withTelemetryOff test + 2 started-worker tests | assertion |
| F1 new branch removed | plain-exception, real empty, real not-json | assertion |
| F1 new branch placed first (before ValueError) | value-error-still-first | assertion |
| own: new branch catches BaseException | NOT caught (50 passed) | - (L3) |
| own: new branch raises INTERNAL | the 3 F1 cases | assertion |
| own: new branch with another sentence ("is broken; ...") | the 3 F1 cases | assertion |
| own: new branch placed second (between ValueError and OSError/RuntimeError) | NOT caught; same result for every input, so no effect | - |
| own: new branch without detail | NOT caught | - (L3) |
| own: new branch adds `tool="speech-<name>"` | NOT caught; the service and screen ignore `tool` for this code | - |
| own: a half cache entry left on failure | the 2 stand-in cases (`{('tiny','int8'): None} == {}`) + test_silence_yields_no_unflagged_segments | assertion |
| own: withTelemetryOff changes the object it is given | new withTelemetryOff test ("leaves its input as it was") | assertion |
| own: withTelemetryOff writes the names in lower case | new test + 4 workerEnv tests | assertion |
| own: withTelemetryOff adds an extra name | new test + 2 workerEnv tests | assertion |
| test: the real-library test without its own AO_MODELS_DIR | both real cases ("answered with None") | assertion |

## Runs at head b2d65c7 (mine)

All of them ran inside the empty network namespace with `ORT_DISABLE_TELEMETRY=1`, `HOME=r29/FR875-look-home` and
`nice -n 10`. The typecheck ran without the namespace: it starts no worker.

| Run | Result | Log |
|---|---|---|
| tests/test_transcribe.py (AO_MODELS_DIR = FR875-look-tiny-models) | 50 passed, 2 skipped (root) | FR875-look-1.log; again after all mutations: FR875-look-14.log |
| the four new F1 tests, verbose | 4 passed (none skipped) | FR875-look-2.log |
| tests/test_no_telemetry.py | 65 passed (87 s) | FR875-look-3.log |
| tests/test_one_job.py | 59 passed | FR875-look-4.log |
| tests/test_api.py | 40 passed | FR875-look-5.log |
| src/worker-env.test.ts | 8 passed | FR875-look-6.log |
| src/fr828-own-process.test.ts | 71 passed | FR875-look-7.log |
| packages/library typecheck | exit 0 | FR875-look-8.log |

Probes: FR875-look-9 (broken tokenizer, network and cache), FR875-look-10 (guard control), FR875-look-11 and -12
(stand-ins at head and with the branch removed, import failure), FR875-look-13 (no model on disk). For FR875-look-12,
transcribe.py was edited and restored with `git checkout` right after the run, and status was empty afterwards.

## What I could not check

- The arm64 Mac versions (huggingface_hub 2.4.0, httpx2 2.16.2) and Windows. My probes ran with 2.6.0 and 2.18.1.
- Whether some real version of the speech library raises a `JobError`-like or `ValueError` for a broken tokenizer. With
  tokenizers 0.23.3 it raises a plain `Exception`.
- A real `MemoryError` during a load: I only ran a stand-in.
- No command was refused by the permission check.

## Questions for the coordinator

1. L1: add `except JobError: raise` first in `_load_model` (with a stand-in test), or leave it as it is? My
   recommendation: leave it for now and note it. It is unreachable today, and the ruling fixed the shape.
2. L2: accept that MemoryError and TypeError during a load read "install it again"? My recommendation: accept. The
   detail keeps the type, and RuntimeError already reads the same.
3. L3 and L4: add the two pinning cases and narrow the copy in a later tests-only task? My recommendation: yes, but
   with low priority. Neither blocks the merge.

## State at the end

- Worktree: `status --short` empty (also with `--ignored`: no FR875 file), HEAD b2d65c7, branch fr-875-offline.
  Nothing committed, stashed or pushed. No probe file was put into the worktree.
- Scratch: I removed my model copies FR875-look-tiny-models, FR875-look-broken-models and
  FR875-look-broken-notree-models, and the empty folder FR875-look-empty-models, each by exact name. Before that, the
  fixture copy was identical to COORD-tiny-models. I kept my logs, FR875-look-home, FR875-look-probe.py and
  FR875-look-mut.py. COORD-tiny-models, the speech clip and the other agents' files are untouched.
- Processes: `ps` shows no pytest, vitest, unshare or worker process of mine.
