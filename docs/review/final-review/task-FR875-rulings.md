# FR-875/876: the coordinator's rulings after the build (9 December 2026)

For the builder of `fr-875-offline` (worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-821`, head 53e9846).
Two rulings, one more round. All rules of your brief still hold (tests first; foreground only; `nice -n 10`; one
command at a time; logs to a file; never `git stash`; never push; a refused command is not tried again in another
spelling or with another tool; in the shared scratch folder remove only files you created, by exact name; **every run
of the media worker's Python carries `ORT_DISABLE_TELEMETRY=1`**; nothing is probed against `/root`).

## Ruling 1 (your A4): the build keeps forcing FR-872's switch only

`apps/desktop/scripts/build-sidecars.mjs` — behaviour unchanged. `childEnv` does NOT set `HF_HUB_OFFLINE`,
`HF_HUB_DISABLE_TELEMETRY` or `DENO_NO_UPDATE_CHECK`.

Reasons: the smoke test's own Python must fetch the tiny model from the hub before the worker starts (`ensure_model`);
nothing the build itself starts runs Deno or calls the hub's usage reports; the packaged program forces all four itself
(`packaging/entry.py`), and the smoke test builds the program's environment from nothing.

To do:

1. Extend the comment above `childEnv` with those reasons, in plain words (two or three lines).
2. One new test in `scripts/build-sidecars.test.mjs` (repository root): `childEnv` given an environment without
   `HF_HUB_OFFLINE` returns one without it. Name the reason in the test's name (the smoke test's own download of the
   tiny model needs the hub). This test pins what exists, so it passes at once: show it can fail by adding
   `HF_HUB_OFFLINE: "1"` to `childEnv` for one run (assertion failure), then take that out again.

## Ruling 2: the `tiny_on_disk` fixture fetches in a child process; the test process stays offline

The test process imports `ao_worker`, so it is offline like the product, and it stays so. The fixture in
`services/media-worker/tests/test_transcribe.py` becomes:

1. In the test process: `download_model("tiny", cache_dir=<models>, local_files_only=True)`. If that returns a folder,
   return it. No network is touched.
2. On a miss: start a CHILD Python (`sys.executable`, `-c`, a few lines) that does
   `from faster_whisper.utils import download_model` and `download_model("tiny", cache_dir=sys.argv[1])`. The child
   must not import `ao_worker`. Its environment is the test process's environment with `HF_HUB_OFFLINE` removed and
   with `ORT_DISABLE_TELEMETRY=1` and `HF_HUB_DISABLE_TELEMETRY=1` set. A time limit of 600 seconds. Build that
   environment in a small helper of its own (a function that takes an environment and returns the child's), so that
   it can be tested.
3. If the child fails or runs out of time: the fixture fails as it does today (an error, not a skip), with a message
   that says the tiny model could not be fetched for the tests and gives the last lines the child wrote.
4. After the child: step 1 again, and return the folder.

Do NOT change `huggingface_hub.constants` or the process's own `HF_HUB_OFFLINE` anywhere in the tests.

Tests and proof:

- A test of the helper: the child's environment has no `HF_HUB_OFFLINE` and has both switches at "1", also when the
  environment given holds `HF_HUB_OFFLINE=1` and holds `ORT_DISABLE_TELEMETRY=0`. Seen to fail first by assertion.
- Mutations: the helper keeps `HF_HUB_OFFLINE`; the helper drops `ORT_DISABLE_TELEMETRY`. Both must fail by assertion.
- **A real run of the four tests with the real tiny model and no network.** I have put two things in place for you
  (do not remove either):
  - the speech clip, in your worktree at `tests/fixtures/downloaded/librispeech-voices-sp0307-sg0042.wav` (ignored by
    git);
  - a copy of the tiny model at
    `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29/COORD-tiny-models`.
  Run the whole of `tests/test_transcribe.py` the way you ran it before (inside the empty network namespace, with a
  temporary HOME, with `ORT_DISABLE_TELEMETRY=1`) and with `AO_MODELS_DIR` set to that copy. Wanted: no errors, and
  the four tests (`test_transcribes_speech_clip`, `test_model_on_disk_loads_without_any_network_contact`,
  `test_damaged_model_on_disk_is_reported_and_not_downloaded`, `test_silence_yields_no_unflagged_segments`) PASSED,
  not skipped. This is also the first real run of Part B's file check against a model the hub wrote: if any of the
  four fails, STOP and report what it says; do not bend the check to make it pass.
  If a test writes into the models folder (the damaged-model test may), make your own copy of my copy first, under a
  name that starts with `FR875-`, and use that.
- **One real run of the child's path**, outside the network namespace, with `ORT_DISABLE_TELEMETRY=1`, a temporary
  HOME and `AO_MODELS_DIR` set to a new EMPTY folder of yours (name starting with `FR875-`): only
  `tests/test_transcribe.py::test_transcribes_speech_clip`, once. If the fetch works, the test passes and the folder
  holds the four files. If the network refuses it, report exactly what the fixture's message says and leave it there:
  one attempt, no other way round.
- Run again at the end: `tests/test_no_telemetry.py`, `tests/test_one_job.py`, `tests/test_tools.py`,
  `tests/test_packaging_entry.py` (as before), `node --test scripts/build-sidecars.test.mjs` at the repository root,
  and `node --test scripts/launch-check.test.mjs` in `apps/desktop`.

## Commit and report

One commit per ruling (or one for both), on `fr-875-offline`, not pushed, with the same two trailer lines as your
earlier commits. Append a section "Rulings after the build" to
`/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-FR875-report.md`: what changed, each run with its numbers and
log name, the two real runs' outcomes in plain words, and anything you are unsure of. Hand back a short report (no
file dumps): the new head, the numbers, the outcome of the two real runs.
