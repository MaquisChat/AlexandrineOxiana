# Report: round 29, stage S1 — the media worker's `--one-job` mode

Builder's report. Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-825`, branch `r29-s1-one-job`,
from 183c299 to **b448e4e** (three commits, not pushed). Logs: `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29/S1-<n>-*.log`.

**Done: yes.** Nothing outside `services/media-worker`, the fake-speech script and the two summary lines was
touched; nothing of stage 2 (no engine, no `packages/library/src`, no `apps/`, no `TRANSCRIPTION_SLOTS`, no
sentence on a screen).

## 1. What was built, file by file (lines added/removed against 183c299)

| File | +/- | What |
|---|---|---|
| `services/media-worker/ao_worker/jobs.py` | +30 −20 | New `execute(job, handler, ctx, cancel_after_return) -> (status, result, error)`: the body of `_run`'s `try/except`, moved unchanged. `_run` calls it; its `finally` is unchanged. Commit 1, alone. |
| `services/media-worker/ao_worker/one_job.py` (new) | 199 | D.4.2 steps 1–8 in order: `harden()` (RLIMIT_CORE (0,0); Linux `prctl(PR_SET_PDEATHSIG, SIGKILL)`, failure ignored); descriptors (frames on `os.dup(1)` as an ASCII line-buffered file; `dup2(2, 1)`; life line `os.dup(0)`; `/dev/null` on 0); refuses `AO_WORKER_TOKEN` (any letter case); reads ONE line ≤ `app.MAX_BODY` (1 MiB) from the life line (end of input before a whole line → `os._exit(70)`); JSON object, `type == audio.transcribe`, `app.validate_job`, `parent` a positive int; Linux `getppid() != parent` → `os._exit(70)`; the life-line daemon thread (`os.read` until `b""`, then `os._exit(70)`); logging to stderr; `accepted`; `Job` + `OneJobContext` (progress frame per whole percent; `workdir` and `popen` raise `JobError("INTERNAL", ...)`; `check_cancelled` inherited); `jobs.execute(job, transcribe.run, ctx, True)`; one `done` or `failed` frame (`ensure_ascii=True`); return 0. Refusal: one `refused` frame `INVALID_REQUEST`, exit 2. `EXIT_PARENT_GONE = 70`. Heavy imports (`app`, `transcribe`) happen after step 2, so a library printing at import cannot reach the frames. |
| `services/media-worker/packaging/entry.py` | +8 −2 | `if args == ["--one-job"]: return one_job_main()`; docstring and usage line name the mode. |
| `services/media-worker/packaging/ao-worker.spec` | +2 | `"ao_worker.one_job"` in `hiddenimports` (the spec lists modules). |
| `packages/library/tests/fixtures/fake-speech/ao-worker` | +6 −1 | `if [ "$1" = "--one-job" ] && [ "$#" -eq 1 ]; then PYTHONPATH="$here" exec ./.venv/bin/python -m ao_worker.one_job; fi` before the last line. |
| `services/media-worker/README.md` | +27 −2 | New section "One transcription in a process of its own (`--one-job`)" with the line protocol; the packaging and smoke-test paragraphs name the mode. |
| `services/media-worker/packaging/smoke_test.py` | +276 | `OneJob` (a line-protocol process, frames read on a thread with times), `make_long_clip` (the smoke clip repeated with `wave` to ≥ 600 s, 601.8 s, ~19 MB in the temporary folder), `one_job_env`, `one_job_line`, `run_one_job` (checks a–d), called in run 2 while that worker runs. Docstring updated. `ABSENCES` unchanged (missing clip/model use the existing `clip`/`model` absences). |
| `.github/workflows/ci.yml` | +2 | In "Bundle size and manifest in the run summary": `grep -ho 'one-job: kill to exit[^"]*' apps/desktop/sidecars/*.smoke.json >> "$GITHUB_STEP_SUMMARY" 2>/dev/null \|\| true`. |
| `.github/workflows/desktop-macos.yml` | +2 | In "Sizes and checksums in the run summary", inside the existing `{ … }` block: the same grep, prefixed `- `, `\|\| true`. |
| `services/media-worker/tests/test_one_job.py` (new) | 538 | J1–J12 and further guard tests (below). |
| `services/media-worker/tests/test_packaging_entry.py` | +17 | J13. |

Commits:
1. `5fd4c82` media worker: move the body of a job's run into jobs.execute (jobs.py, J9)
2. `26d2d60` media worker: one transcription in a process of its own (ao_worker.one_job) (one_job.py, J1–J8, J10–J12 and extras)
3. `b448e4e` media worker: `ao-worker --one-job`, its smoke checks and the fake-speech script (entry, spec, fixture script, README, smoke test, the two summary lines, J13, the fixture-script test)

## 2. The tests, what each asserts, and how each first failed

Subprocess tests run `python -c "<prelude>; from ao_worker import one_job; sys.exit(one_job.main())"` (J1 runs
`python -m ao_worker.one_job` itself) with the fake `faster_whisper` on `PYTHONPATH`, a planted fake `tiny` model in a
temporary `AO_MODELS_DIR`, `AO_FAKE_SPEECH_CONTROL` set, standard input kept open as the life line, stdout and stderr
drained on threads. A prelude monkeypatches a handler in the child where a test needs it (so the descriptor handling
is the real one). The recording's file name contains "Kumasi", as do the fake's segments.

First failures: J9 in `S1-1-J9-red.log` (8 failed: `AttributeError: module 'ao_worker.jobs' has no attribute
'execute'`); all one-job tests in `S1-4-onejob-red.log` (25 failed: the child exits 1 with `No module named
'ao_worker.one_job'`, J6 and the progress test with `ModuleNotFoundError`, J5 with "timed out waiting for the fake to
hold the transcription"); J13 in `S1-13-J13-red.log` (`assert 2 == 42`: the entry printed its usage); the
fixture-script test in `S1-15-fixture-red.log` against the old script (`assert 2 == 0`: the long-lived worker refused
the JSON line as a token). Since the module-missing failure is the same for every one-job test, each guard was ALSO
proven by a mutation run (section 3), which is the stronger evidence.

| Test | Asserts |
|---|---|
| J1 `test_one_job_answers_accepted_progress_and_done_with_texts` | `returnText: true`: first frame `accepted`, last `done`, exactly one `done`, only accepted/progress/done, progress values strictly rising, `result.texts` keys exactly the two names, `meta.model == "tiny"`, the text is in the frame but "Kumasi" is not in stderr, nothing under the job folder but the input; exit 0 |
| J2 `test_one_job_refuses_other_job_types` | `image.proxy` → one `refused` `INVALID_REQUEST`, exit 2, no handler called (patched handlers write a mark) |
| J3 `test_one_job_validates_like_the_worker` | `model: "huge"` → `refused` with exactly the worker's `BadRequest` text, exit 2, no handler called |
| J4 `test_one_job_failure_carries_no_text` | handler raises `ValueError("Kumasi market words")`: frames `accepted`, `failed` `{INTERNAL, "ValueError in audio.transcribe"}`; "Kumasi" absent from stdout and stderr (log level DEBUG); exit 0 |
| J5 `test_one_job_ends_at_end_of_input_while_busy` | fake held (marker of this pid seen), close stdin: exit 70 within 1 s, no `done`/`failed` |
| J6 `test_one_job_refuses_children` | `ctx.popen([...])` and `ctx.workdir` raise `JobError` `INTERNAL`; `popen` still raises with `workdir` patched to work; nothing created |
| J7 `test_one_job_sets_no_core_files` | helper started with core files allowed (soft = hard via `preexec_fn`); in the job: `getrlimit(RLIMIT_CORE) == (0, 0)`, Linux `PR_GET_PDEATHSIG == 9`, descriptor 0 is `/dev/null` |
| J8 `test_one_job_line_size_is_bounded` (3 cases) | a 2 MiB line; 2 MiB with no end of line and stdin open; a line of 1 MiB + 1 byte: each `refused` "too long", exit 2, no handler; plus `test_one_job_line_of_exactly_the_bound_is_run` (1 MiB exactly is run) |
| J9 `test_execute_maps_errors_as_run_did` (8 cases) | done; done after a cancel (media: cancelled; tool: done); JobCancelled; JobError (with/without cancel); other exception (with/without cancel): exact tuple from `execute`, and `_run` ends the job with the same status/result/error |
| J10 `test_stray_print_does_not_break_the_frames` | `print()` and `os.write(1, …)` during the model load: every stdout line parses, last is `done`, both stray lines are in stderr |
| J11 `test_empty_request_exits_70` | stdin closed before any line: exit 70, nothing on stdout; plus `test_input_closed_inside_the_line_exits_70` |
| J12 `test_token_in_environment_is_refused` | `AO_WORKER_TOKEN` and `ao_worker_token`: `refused`, exit 2, token value nowhere in the output |
| J13 `test_entry_accepts_one_job_exactly` | `["--one-job"]` dispatches to `one_job.main` (its return value comes back); `--one-job x`, `--one_job`, `--one-jo`, `--one`, `-one-job`, `--ONE-JOB`, `x --one-job`, `--one-job=` → 2, not dispatched; usage names `--one-job` |
| extra `test_progress_frames_once_per_whole_percent` | 0.02, 0.021, 0.029, 0.03, 0.025, 0.5, 2.0 → frames 0.02, 0.03, 0.5, 1.0 |
| extra `test_a_request_that_is_not_one_json_object_is_refused` (3) | text, JSON array, invalid UTF-8 → `refused`, exit 2 |
| extra `test_the_parent_must_be_a_process_id` (5) | missing, string, bool, 0, negative → `refused`, exit 2 |
| extra `test_a_parent_already_gone_exits_70` (Linux) | `parent: 1` → exit 70, no frames |
| extra `test_frames_are_one_ascii_line_whatever_the_text` | U+2028, newline, é, 中 in the texts: stdout is ASCII, exactly 2 lines, text round-trips |
| extra `test_a_cancelled_end_is_a_failed_frame` | `JobCancelled` → `failed` `{INTERNAL, "cancelled in audio.transcribe"}` |
| extra `test_a_job_error_is_a_failed_frame_with_its_code` | model folder without `model.bin` → `failed` `MODEL_UNAVAILABLE`, `tool: speech-tiny` |
| extra `test_the_fake_speech_script_runs_one_job` | `<fake-speech>/ao-worker --one-job` gives `accepted` … `done` with both texts, exit 0 |

## 3. Mutations (each alone, file restored after each; `S1-10-mutations.log`, `S1-11-…`, `S1-21-M23.log`)

Script: `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29/mutate_one_job.py`. All 26 one-job mutations CAUGHT by assertion (the two that end in a wait now fail with
"the one-job process did not end within N s", an `AssertionError`), plus 3 entry mutations.

| Design H | Mutation | Caught by |
|---|---|---|
| M19 | life-line thread not started | J5 (also smoke (c) when PDEATHSIG is also removed, below) |
| M20 | `str(e)` in the error message / in the log | J4 (both) |
| M21 | `OneJobContext.popen` inherited | J6 (survived the first version of J6, because the base `popen` calls the overridden `workdir`; J6 now patches `workdir` and checks `popen` alone) |
| M22 | no `setrlimit` | J7 |
| M23 | entry accepting `startswith("--one")`, `args[0] == "--one-job"`, `args[:1] == [...]` | J13 (all three) |
| M27 | `dup2(2, 1)` removed | J10 |
| M28 | empty request read as a refusal (exit 2) | J11 and the cut-line test |
| (mine) | `harden()` not called; no PDEATHSIG; 0 not `/dev/null` | J7 |
| (mine) | no token check; token check by exact case only | J12 |
| (mine) | no buffer bound (survived the first J8, caught by the new no-end-of-line case); no whole-line bound; bound one byte short | J8 cases; exact-bound test |
| (mine) | no type check; no `validate_job`; no parent check; no `getppid` check | J2; J3; parent tests; parent-gone test |
| (mine) | `ensure_ascii=False`; progress on every call; no `accepted`; `done` twice; cancelled end without error; life line exiting 0 | ASCII test; progress test; J1; J1; cancelled test; J5 |

M1–M18, M24–M26 belong to the engine (stage 2): not in this stage.

Smoke test as a gate (`S1-18-smoke-onejob-mutated.log`): with the life-line thread AND PR_SET_PDEATHSIG removed from
one_job.py, check (c) FAILS ("goneMs: None") and the run exits 1; restored with `git checkout -- one_job.py` (the
file was committed).

## 4. Runs

| Run | Result |
|---|---|
| `tests/test_one_job.py` (final: 37 tests) | 36 passed in 4.67 s before the fixture-script test; that test alone 1 passed (S1-16); all within the whole suite below |
| `tests/test_api.py` after the `execute` move | 33 passed, 27.3 s |
| `tests/test_one_job.py tests/test_transcribe_cancel.py` after the move | 19 passed, 0.9 s |
| `tests/test_packaging_entry.py` | 7 passed, 0.65 s |
| Worker's whole suite (`-m pytest`, at b448e4e's code before the last print rename; the rename touches only a print in smoke_test.py, which no pytest imports) | **475 passed, 6 skipped, 136 s** (skips existed before: clip and DNG not downloaded in this worktree; two root-permission tests) |
| `node --test scripts/build-sidecars.test.mjs apps/desktop/scripts/build-macos.test.mjs apps/desktop/scripts/mac-targets.test.mjs` | 59 passed (the build-sidecars test reads `ABSENCES` from smoke_test.py; the other two read the Mac workflow) |
| Lint/type check | none is defined for the worker (no ruff/mypy in `pyproject.toml`, the root scripts or CI). I parsed every changed Python file with the 3.12 grammar (CI also tests 3.12) and ran `ruff --select F,E9` on them: clean. |
| Library vitest files that start the fake-speech script | **none exist**: grep for `fake-speech` under `packages/library/src` and `apps/library-service/src` finds nothing. Its only users are the Playwright e2e specs (`e2e/fixtures.ts`, `e2e/whole-channel.spec.ts`, `e2e/capture.spec.ts`), not run here (they need the built app). The script is covered by `test_the_fake_speech_script_runs_one_job` and the unchanged worker path by nothing new (its last line is unchanged). |

No test needed a second run for a time-out.

## 5. The smoke test: what ran here, what only the build machines can run

No packaged worker exists in the worktree (`apps/desktop/sidecars` absent); I did not build one. Instead:

- `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29/srcworker/ao-worker`: a shell stand-in that runs `packaging/entry.py "$@"` with the worktree's venv (so `--one-job`
  goes through the real entry dispatch, unfrozen).
- `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29/smoke_driver.py`: imports `smoke_test`, points `SPEECH_CLIP` and `DNG_FILE` at the main checkout's downloaded
  fixtures (read only; the worktree has none), uses the real `tiny` model in `~/.cache/ao-worker-smoke-models`
  (no download), and runs either the whole `main()` or only run 2's worker plus `run_one_job`.

Results with the REAL faster-whisper and `tiny`:
- Whole smoke test (`S1-19-smoke-full.log`, report `S1-19-smoke-full.json`): **PASSED, 35/35 checks**, including every
  old check and the new ones. The report holds `info.oneJob`; the workflows' grep finds exactly that line in it.
- One-job part at the final head (`S1-24-smoke-onejob-final.log`), the printed line:
  `one-job: kill to exit max 32 ms; parent killed, child gone in 5 ms; worker still answering; load tiny 829 ms`
  (kills 11/16/32 ms; phase at the kills: accepted, progress 0.02, progress 0.05 — at 1 s the helper is still
  starting, at 3 s decoding, at 6 s inside `model.transcribe`; clip 601.8 s). Earlier runs: load tiny 3952 ms (cold
  file cache), 353, 600 ms; kills max 32–34 ms; child gone 5–6 ms.

Only the build machines can show: the FROZEN program as a second copy beside the frozen worker (PP1's question), the
macOS life line without PDEATHSIG (check (c) on a Mac depends only on the life-line thread getting the interpreter
lock while recognition runs), and the Mac numbers in the run summary.

## 6. Where the code differed from the design, and what I did

1. **Line numbers** as the brief said (`transcribe.run` at 187, `_run` at 286, texts at 260–266): no difference in substance.
2. **The handler lookup in `_run`.** The old body did `self.handlers[job.type](job, ctx)` inside the `try`, so a missing
   handler was a failed job (`KeyError in …`). To keep the move exact, `_run` passes `lambda j, c: self.handlers[j.type](j, c)`
   to `execute`, so the lookup still happens inside its `try`.
3. **`execute`'s tuple for "done after a cancel"** is `("cancelled", result, None)` (the moved code keeps `result`);
   `_run` ignores the result unless done, as before. J9 pins that tuple.
4. **`parent` is required** (a positive int, not a bool) on every system; the design says the engine always sends it
   and compares it only on Linux. A request without it is `refused`.
5. **An end of input after part of a line** exits 70 like an empty read (the design names only the empty read).
6. **Heavy imports after the descriptor step**: `app`, `transcribe` are imported inside `main()` after `dup2`, so the
   design's "steps 1 to 8 in that order" also hold for anything printed at import.
7. **The fake-speech branch** also requires exactly one argument (`[ "$#" -eq 1 ]`), matching the entry's "exactly".
8. **Smoke-test bounds** follow the coordinator, not D.4.4: SIGKILL to exit ≤ 2 s (D.4.4 says 1 s); (d) added.
9. **"load tiny"** is measured from outside as the time between the progress frame sent before the model load (0.02,
   after decoding and the voice filter) and the first one after it (0.05). It is the model load in a fresh process,
   plus a frame's travel.
10. **The summary lines read the smoke REPORT** (`apps/desktop/sidecars/*.smoke.json`, written by `--report` and already
    uploaded by both workflows), not the console: `build-sidecars.mjs` prints the smoke output straight to the step
    log, and capturing it would have meant changing the smoke step itself, which the brief forbids. The line is
    printed to the console too (exactly one console line starts with `one-job:`; the section header and a check name
    were renamed so that nothing else does).
11. **J7 strengthened**: the helper starts with core files allowed, so the test fails without `setrlimit` even on a
    machine whose default is already (0, 0) soft. On a machine whose HARD limit is 0 the mutation cannot show.

## 7. What I am unsure of

- **PyInstaller on macOS**: I assume the one-folder bootloader runs Python in the same process (no fork), so the
  helper's pid is the one the engine spawned. On Linux the `getppid` check would expose a forking bootloader (smoke
  (a) would fail with exit 70); on macOS the check is skipped, so a fork there would only show as a slower life line.
- **macOS life line under load**: smoke (c) on a Mac measures the life-line thread alone; if a native step holds the
  interpreter lock for more than 3 s, the Mac smoke run fails (by the coordinator's ruling). Not measurable here.
- **"Recognition still running at the kills"**: at the 1 s kill the helper is still starting (phase "accepted" here;
  in a frozen program possibly before `accepted`); the check asserts only that it had not ended. The 6 s kill landed
  inside `model.transcribe` here.
- **The workflows' grep** relies on the report's JSON putting the line on one line inside quotes (it does; ASCII,
  no quote character in it). A missing report or line writes nothing and does not fail the step.
- **`__pycache__`** folders appeared under the fake-speech `faster_whisper` folder from the test runs (git-ignored;
  left in place).
- The full-suite run was at the commit before the last amend (a print text in smoke_test.py, not imported by pytest);
  the one-job smoke part was rerun after it.

Scratch files I made and kept as evidence: `mutate_one_job.py`, `smoke_driver.py`, `srcworker/ao-worker` and the
`S1-*` logs in `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29/`.

## 8. Final state

`git -C /home/user/AlexandrineOxiana/.claude/worktrees/fr-825 status --short`: empty.

```
b448e4e media worker: `ao-worker --one-job`, its smoke checks and the fake-speech script
26d2d60 media worker: one transcription in a process of its own (ao_worker.one_job)
5fd4c82 media worker: move the body of a job's run into jobs.execute
183c299 Merge fr-837-overwrite-retry into the join for build 28
```
