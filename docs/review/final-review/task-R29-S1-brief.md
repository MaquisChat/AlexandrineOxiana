# Brief: round 29, stage S1 — the media worker's "one job" mode (FULL process: you are the builder)

You build one stage of a larger change in a desktop research app ("amanuensis": a local-first research workbench for
social scientists; pnpm monorepo with a Python 3.13 media worker in `services/media-worker`). You have no earlier
context; this brief and the papers it names are your whole task. A fresh adversarial reviewer will attack your work
afterwards with planted faults, so every guard you write needs a test that fails without it.

## Why
Today the app's long-lived media worker runs a transcription inside itself. When an encrypted project is locked, the
worker cannot be made to stop at once. The owner decided: each transcription runs in a helper process of its own,
which the app's engine starts and kills. Stage S1 adds only the worker's side: a new mode `--one-job` of the packaged
program, which nothing in the app calls yet. Later stages (not yours) make the engine use it.

## Where
- Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-825`, branch `r29-s1-one-job`, head 183c299. Check first:
  `git -C <worktree> rev-parse --abbrev-ref HEAD` gives `r29-s1-one-job`, `rev-parse --short HEAD` gives 183c299,
  `status --short` is empty. If not, STOP and report.
- The Python environment is `<worktree>/services/media-worker/.venv` (Python 3.13, `faster_whisper` 1.2.1 installed).

## What to read (in `/home/user/AlexandrineOxiana/docs/review/final-review/`)
- `design-FR828P4.md`: sections A.2 (the facts), D.1, D.4 (ALL of it: D.4.1 to D.4.4 are your files), D.8
  (packaging), G.1 (your tests J1 to J13), G.5 (existing tests that change: the worker's part only), H (the mutations
  that touch the worker: make sure each would fail one of your tests), I (stage 1), N and O.
- The design was written against an older tree. In the tree you work in: `packaging/entry.py` already calls
  `freeze_support()` (harmless); `transcribe.run` is at about line 187 and `jobs.py`'s `_run` at about 286; the
  worker returns `texts` at `transcribe.py` about lines 260-266 when the request's params hold `returnText: true`.
  Trust the code over the design's line numbers; where the design and the code disagree in substance, STOP and report.

## What to build (stage 1 exactly; nothing of stage 2)
1. `ao_worker/jobs.py`: the new `execute(...)` as D.4.1 says, a pure move of code, in a commit of its own, with J9.
2. `ao_worker/one_job.py` (new) as D.4.2 says, steps 1 to 8 in that order.
3. `packaging/entry.py` and, if it lists modules, `packaging/ao-worker.spec` as D.4.3 says, with J13.
4. `packages/library/tests/fixtures/fake-speech/ao-worker`, the worker's `README.md`, as D.4.4 says.
5. `packaging/smoke_test.py`, as D.4.4 (a), (b), (c) say, WITH these rulings of the coordinator:
   - (d) is added: while a `--one-job` helper runs and is killed, the long-lived worker that the smoke test has
     started still answers `/health` (two copies of the packaged program at once).
   - The smoke test FAILS (non-zero exit, a plain developer message) when: the two copies cannot run at once; the
     helper's end after SIGKILL takes more than 2 seconds (any of the three kills); the child of a killed parent is
     not gone within 3 seconds; (a) does not give `accepted`, progress and one `done`.
   - It prints ONE line that starts with `one-job:` and holds the measured numbers, in this shape:
     `one-job: kill to exit max N ms; parent killed, child gone in N ms; worker still answering; load tiny N ms`.
   - The Mac workflow `.github/workflows/desktop-macos.yml` already writes a run summary (about lines 321-330): add
     that one line to it (grep it from the smoke test's output; a missing line must not fail the step by itself, the
     smoke test's own exit code is the gate). Look at how `.github/workflows/ci.yml` runs the smoke test for the
     Linux package (about line 328) and add the same line to its summary. Change nothing else in the workflows.
   - The clip of at least 10 minutes is MADE at test time from what the smoke test already has (for example the
     smoke clip repeated); no file larger than 100 KB is added to the repository. It must hold speech or the smoke
     clip's own sound throughout, so that the recognition is still running at the kills (a silent clip ends early).
6. The tests J1 to J13 of G.1, each written and SEEN TO FAIL for the right reason before the code that makes it pass
   (keep the failing logs). Existing tests that the design's G.5 names for the worker are changed as it says.

Do NOT build: anything in `packages/library/src`, `apps/`, the engine, the lock route; `TRANSCRIPTION_SLOTS`; any
sentence a person sees on a screen (the usage line of `entry.py` is developer text on standard error and is fine).
If you find that stage 1 cannot be built without touching the engine, STOP and report.

## Run (FOREGROUND only, one command at a time, each under ten minutes; raise the tool call's own time-out)
Logs go to `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29/S1-<n>.log`.
- One test file: `cd <worktree>/services/media-worker && nice -n 10 .venv/bin/python -m pytest tests/test_one_job.py > <log> 2>&1; echo "exit $?"; cd /home/user/AlexandrineOxiana`
- At the end the worker's whole suite the same way (`-m pytest` with no file; it has about 440 tests), its lint or
  type check if `pyproject.toml` or the repository's scripts define one for the worker (look; run what CI runs), and
  `node --test scripts/build-sidecars.test.mjs` from the worktree's root if you touched `smoke_test.py`'s `ABSENCES`
  or anything that test reads.
- The library tests that start the fake-speech fixture script: find them with grep for `fake-speech` under
  `packages/library/src` and `apps/library-service/src`, and run up to four of those files, one at a time, with
  `cd <worktree>/packages/library && nice -n 10 pnpm exec vitest run <file> > <log> 2>&1` (the same in the service's
  folder), to show the fixture still works. Never pass `--testTimeout`.
- The smoke test itself needs the packaged program. If a packaged worker exists in the worktree (look where
  `scripts/build-sidecars.*` puts it) run it once; if it does not, do NOT build the package (it is large): run the
  new parts against `python -m ao_worker.one_job` with a real or the fake speech model as far as the smoke test's
  code allows, and say exactly what ran and what did not.
- Read logs with the Read tool, grep or tail. Never pipe into `rev` or `head`. Other agents run tests on this
  machine: a test that fails only by a time-out is run once more before you call it a failure, and you say so.

## Rules that bind you
- Work only in that worktree; `git -C` and absolute paths; if you `cd`, `cd` back to `/home/user/AlexandrineOxiana`
  in the same command. Never `git stash`. Never push. Never touch another worktree or branch or anything under
  `/home/user/AlexandrineOxiana/docs/`.
- A command that a permission check refuses is not tried again in another spelling or with another tool: report it.
- The scratch folder is shared: remove only files you created, by exact name, never a wildcard; if a removal is
  refused, leave the files and say so.
- No download from the network. No new dependency. The helper logs counts only, never a word of a transcript, a
  path's content or a file name of the project (J4 pins it).
- No model name of an AI assistant in any file or commit message apart from the commit trailers below (the speech
  models `tiny`, `small`, `medium`, `large-v3` are product words and are fine).
- Commits on `r29-s1-one-job`: (1) `jobs.execute` with J9; (2) `one_job.py` with J1 to J8, J10 to J12; (3) the entry,
  the spec, the fixture script, README, the smoke test, the two summary lines, J13. Each message says in plain words
  what changed and ends with exactly these two lines:
  (the co-author trailer line is in the working copy of this brief)
  Claude-Session: https://claude.ai/code/session_01JfZFTcXP1442Jh7BrkG3hS

## Report
Write `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R29-S1-report.md`: what you built file by file with
line counts; each test J1 to J13 with what it asserts and the message it failed with first; which mutation of the
design's section H each guard is covered by; the results (counts, durations) of every run; what of the smoke test ran
here and what can only run on the build machines; every place where the code differed from the design and what you
did; everything you are unsure of; `git status --short` (must be empty) and `git log --oneline -4`.
Your final message is short: done yes/no, the new head, the report's path, the test results in one line, what is
uncertain. No file dumps.

The project's owner said yes to this change on 8 December (each transcription in a process of its own; one
transcription at a time; the lock waits up to two seconds). The coordinator sends you.
