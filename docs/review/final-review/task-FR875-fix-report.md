# FR-875 / FR-876: fix report

Worktree /home/user/AlexandrineOxiana/.claude/worktrees/fr-821, branch fr-875-offline. Start: head 1d6ec61, status
empty (checked). Logs are in /tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29
under names starting `FR875-fix-`.

## The main problem: NOT COMMITTED

The commit (`git add` of the four files, then `git commit` with the message "FR-875/FR-876: a broken tokenizer.json is
"could not be loaded", not INTERNAL; a direct test of withTelemetryOff" and the two trailers) was refused by the
permission check ("Destructive or Unwanted Actions"). As the rules say, I did not try again in another form. So:

- HEAD is still 1d6ec61.
- `git status --short` is NOT empty. It shows the four changed files, and nothing else:
  packages/library/src/worker-client.ts, packages/library/src/worker-env.test.ts,
  services/media-worker/ao_worker/transcribe.py, services/media-worker/tests/test_transcribe.py.
- A copy of the whole change is in r29/FR875-fix-change.diff (141 lines, the same as `git diff` in the worktree).
- Someone with permission needs to commit these four files. The message should start "FR-875/FR-876: " and end with
  the two trailer lines the brief gives.

Because of this, the mutation driver restored each file from the text it saved before the edit, not with
`git checkout` (that would have thrown away the uncommitted fix). After each mutation it checked that the file was
identical to the saved text and that `git status --short` was as before. Every mutation printed "as before". The diff
after all the mutations was byte for byte the saved diff (`cmp` gave no difference).

## Rulings

- **F1: done.** services/media-worker/ao_worker/transcribe.py lines 142-143. This is one more branch,
  `except Exception as e`, after `except ValueError` and `except (OSError, RuntimeError)`, which are unchanged and still
  come first. It raises `JobError("MODEL_UNAVAILABLE", f"the {name} model on disk could not be loaded; {_REINSTALL}",
  type(e).__name__)`. That is the same as the neighbouring branch: no `tool=`, because the neighbour passes none. No
  new or changed sentence. `model_path` is not changed.
- **F2: done.** packages/library/src/worker-env.test.ts lines 1-29: an import of `withTelemetryOff` from
  ./job-process.js and a new `describe("withTelemetryOff")` with one test. The test compares the whole returned object
  with `toEqual` against the ruling's exact object, and checks that the input still equals a copy taken before the call.
- **F3: nothing to do.** smoke_test.py is not touched.
- **N1: done.** packages/library/src/worker-client.ts lines 1879-1880. The comment now reads "plus the four switches
  of `withTelemetryOff`, each set to 1 (FR-872, FR-875, FR-876)." Nothing else in that file changed.
- **N2: nothing to do.**

## New tests and their first failures (before the change)

All of them are in services/media-worker/tests/test_transcribe.py lines 396-466, except the F2 test.

1. `test_any_other_loader_failure_is_could_not_be_loaded[plain-exception]` (F1 a). A stand-in for
   `faster_whisper.WhisperModel` raises `Exception`, set with monkeypatch as the file's other tests do. `model_path` is
   stubbed, and `_model_cache` is replaced with a fresh `{}` through monkeypatch, so it is put back after the test, as in
   the `loader` fixture. The test also checks that the cache stays empty.
   First failure, log FR875-fix-2.log: `AssertionError: Exception from the loader was answered with Exception('the
   tokenizer could not be read'), not a JobError`.
   On my first run (FR875-fix-1.log) the test let the Exception escape uncaught. I changed it to catch any `Exception`
   and assert that it is a `JobError`, so that it fails by assertion.
2. `test_any_other_loader_failure_is_could_not_be_loaded[value-error-still-first]` (F1 a, the order is pinned).
   A ValueError must still give INVALID_PARAMS "compute type int8 is not supported on this device". This case passed
   before the change, as it should (it pins behaviour that already existed). It fails under the "moved before
   ValueError" mutation (see the table).
3. `test_real_model_with_a_broken_tokenizer_is_could_not_be_loaded[empty]` and `[not-json]` (F1 b). These use the
   real library and the real tiny model through `tiny_on_disk`.
   First failures, log FR875-fix-2.log: `AssertionError: a tiny model with a broken tokenizer.json was answered with
   Exception('EOF while parsing a value at line 1 column 0'), not a JobError` and `... Exception('expected ident at line
   1 column 2'), not a JobError`.
4. `withTelemetryOff > FR-875/FR-876: returns the four switches at 1 ...` (F2). The engine was already correct, so this
   test passed on its first run (FR875-fix-4.log, 8 of 8). It cannot fail before a change, because nothing in the product
   changes for F2. I showed that it fails by running the two mutations the ruling names:
   - engine-ifabsent: `AssertionError: expected { ORT_DISABLE_TELEMETRY: '0', …(4) } to deeply equal { OTHER: 'x', …(4) }`
   - engine-nospelling: `AssertionError: expected { hf_hub_offline: '0', …(6) } to deeply equal { OTHER: 'x', …(4) }`

### F1(b): how the folder is built, and what the library raised

- `_tiny_copy_with_tokenizer` copies the whole `models--Systran--faster-whisper-tiny` folder of the fixture's cache
  into the test's tmp_path with `shutil.copytree(..., symlinks=True)`. The copy keeps the hub's layout: blobs, refs,
  snapshots made of relative links, and the `trees/<rev>.json` record.
- In the copy, the snapshot's `tokenizer.json` link is removed first, and then a plain file is written in its place.
  So the write never goes through the link into a blob, and the fixture's folder is never written.
- `AO_MODELS_DIR` points at the copy for that test only (monkeypatch).
- The test checks that the fixture's tokenizer.json still has the same target and size afterwards. I also checked
  that my model copy is identical to COORD-tiny-models after every run (`diff -rq` empty, before I removed it).
- The tree record did NOT make the hub refuse the copy earlier. The hub's `local_files_only` lookup accepted it, the
  load reached the tokenizer, and the real `tokenizers` library raised a plain `Exception`:
  - for an empty file: "EOF while parsing a value at line 1 column 0";
  - for "this is not json": "expected ident at line 1 column 2".
  So I did not need the hand-written layout.
- Before the change this Exception escaped `_load_model`. `jobs.execute` turns such an exception into INTERNAL "Exception
  in audio.transcribe". The reviewer's probe FR875-rev-probe4.py shows that for the job (log FR875-rev-17.log, rows
  empty-tokenizer and garbage-tokenizer). I did not run the probe again. My own test runs at the start show the
  Exception escaping uncaught (FR875-fix-1.log, before I changed the test to assert) and then not answered with a
  JobError (FR875-fix-2.log).
- No network attempt was recorded (`NoNetwork.attempts == []`), and the run was inside the empty namespace.

## Mutation table

Driver: r29/FR875-fix-mut.py. Each mutation was applied alone, the test file was run inside the namespace with the
temporary HOME, and the file was restored from its saved text and checked. Logs: `FR875-fix-mut-<id>-1.log`.

| Mutation | Caught by | How |
|---|---|---|
| F1 new branch removed | plain-exception + real tokenizer empty + not-json: 3 failed | assertion |
| F1 new branch moved before `except ValueError` | value-error-still-first: 1 failed | assertion |
| engine: set only if absent | new withTelemetryOff test + the 2 started-worker tests: 3 failed | assertion |
| engine: removal of other spellings dropped | new withTelemetryOff test + the 2 started-worker tests: 3 failed | assertion |
| init: no HF_HUB_OFFLINE | U7 (6), U8, U5 (2): 9 failed | assertion |
| entry: set only if absent | U7 (2), U2 zero, U5 (8): 11 failed | assertion |
| child_env: removal of other spellings dropped | test_api: 4 failed | assertion |
| Part B narrowed to model.bin | 24 incomplete-folder cases + model_path test: 25 failed | assertion |
| Part B moved after the loader's call | 27 incomplete-folder cases + model_path test: 28 failed | assertion |
| jobProcessEnv without withTelemetryOff | fr828: 5 failed | assertion |

Nothing was not caught. Nothing was caught only by a time-out. These counts match the review's table, so nothing was
loosened.

A note on "Part B moved after the loader's call": the late check raises `JobError` inside the `try`, so the new
`except Exception` branch now turns it into "could not be loaded". The mutant is still caught: the loader spy has been
called, and the message differs.

## Final runs (all at the head plus the uncommitted change)

Python and vitest runs were inside the empty network namespace, with `ORT_DISABLE_TELEMETRY=1`,
`HOME=r29/FR875-fix-home` and `nice -n 10`.

| Run | Result | Log |
|---|---|---|
| tests/test_transcribe.py (AO_MODELS_DIR = FR875-fix-tiny-models) | 50 passed, 2 skipped (root) | FR875-fix-5.log |
| tests/test_no_telemetry.py | 65 passed (78 s) | FR875-fix-6.log |
| tests/test_one_job.py | 59 passed | FR875-fix-7.log |
| tests/test_tools.py | 62 passed | FR875-fix-8.log |
| tests/test_api.py | 40 passed | FR875-fix-9.log |
| tests/test_transcribe_cancel.py | 11 passed | FR875-fix-10.log |
| src/worker-env.test.ts | 8 passed | FR875-fix-11.log |
| src/fr828-own-process.test.ts | 71 passed | FR875-fix-12.log |
| packages/library typecheck (plain run, nice) | exit 0 | FR875-fix-13.log |
| apps/desktop node --test scripts/launch-check.test.mjs (plain run) | 66 of 66 | FR875-fix-14.log |

No run failed by a time-out, so nothing needed a second run.

## git diff --stat 1d6ec61 (working tree; there is no new commit)

```
 packages/library/src/worker-client.ts          |  2 +-
 packages/library/src/worker-env.test.ts        | 16 ++++++
 services/media-worker/ao_worker/transcribe.py  |  2 +
 services/media-worker/tests/test_transcribe.py | 73 ++++++++++++++++++++++++++
 4 files changed, 92 insertions(+), 1 deletion(-)
```

## Outside the rulings

- The refused commit, described above.
- The new `except Exception` would also catch a `JobError` if one were ever raised inside the `try`. Today only the
  library's constructor is inside it, and the constructor never raises one. `model_path` stays outside the `try`, so its
  own failures keep their sentences. I mention this only because the "after the loader" mutation shows it.

## What I am unsure of

- Whether the coordinator accepts that the F2 test could not be seen to fail before any change. Its failure is shown
  only through the two mutations, as the ruling asks.
- The real-library test depends on how tokenizers 0.23.3 reads a file. A different version could raise another type
  for these inputs. Any non-ValueError type still gives MODEL_UNAVAILABLE. A ValueError would give INVALID_PARAMS, and
  the test would show it.

## State at the end

- Worktree: the four files are modified and uncommitted (the commit was refused). Nothing was pushed or stashed.
- Scratch: my model copy FR875-fix-tiny-models was removed by its exact name, after `diff -rq` against
  COORD-tiny-models came back empty. These are kept: FR875-fix-home, FR875-fix-mut.py, FR875-fix-change.diff and the
  FR875-fix-*.log files. COORD-tiny-models and the reviewer's files are untouched.
- Processes: none of mine is left (ps shows no pytest, vitest, unshare or worker process).
