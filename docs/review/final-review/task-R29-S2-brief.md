# Brief: round 29, stage S2 — the engine runs each transcription in a helper process of its own (FULL process: you are the builder)

You build one stage of a larger change in a desktop research app ("amanuensis": a local-first research workbench for
social scientists; pnpm monorepo, Node 22, TypeScript strict, ESM, Vitest, with a Python 3.13 media worker). You have
no earlier context; this brief and the papers it names are your whole task. A fresh adversarial reviewer will attack
your work afterwards with planted faults, so every guard you write needs a test that fails without it.

## Why
Today the app's long-lived media worker runs a transcription inside itself. When an encrypted project is locked the
engine asks the worker to stop, but the worker cannot be made to stop at once, so the decrypted recording can stay in
use after "Lock project". The owner decided: each transcription runs in a helper process of its own, which the
engine starts and KILLS (at a lock, a cancel, a destruction of the recording, and when the library closes). Stage S1
(done, the base of your branch) added the worker's mode `--one-job`: it reads one request line from its standard
input, writes line frames (`accepted`, `progress`, one `done` or `failed`, or `refused`) to its standard output, and
ends itself with exit code 70 when its standard input is closed. Stage S2, yours, is the engine's side. After S2 the
lock route still answers at once (a later stage makes it wait); but the kill has been sent inside the lock, before
the working folder's name is removed.

## Where
- Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/rehearsal`, branch `r29-s2-own-process`, head b448e4e
  (stage S1's head). Check first: `git -C <worktree> rev-parse --abbrev-ref HEAD` gives `r29-s2-own-process`,
  `rev-parse --short HEAD` gives b448e4e, `status --short` is empty. If not, STOP and report.
- The worktree has `node_modules` and the media worker's Python environment (`services/media-worker/.venv`).

## What to read (in `/home/user/AlexandrineOxiana/docs/review/final-review/`)
- `design-FR828P4.md`, the judged design: A (the fault and the facts), C, D.1 (the life of one process), D.2 (the
  lock: exact order and guarantee), D.3 (every other end), D.5.1, D.5.2, D.5.3 WITHOUT `lockSettled`'s use in the
  route, D.5.5, D.6, D.7, G.2 (your tests K1 to K20 and K22 to K25), G.3 and G.4 as far as they belong to stage 2,
  G.5 (existing tests that change), H (the mutations: make sure each that touches your code would fail one of your
  tests), I (stage 2), J (where the reviewer will attack first), N and O.
- `task-R29-ruling-sheet.md`, section 6: WHAT NO LONGER FITS THE CODE. The design was written against an older tree;
  the line numbers and four shapes have changed. In short: (1) `worker-client.ts`'s lines moved (`onLock` about
  705-710, `onDestroy` 715-722, the post and poll 756-800, `finally` 881-909, `tail` 1005, `endForLock` 1064,
  `close()` 371-376, `run` 578, `startWorker` 1608); (2) the texts in the answer are in since round 28: `inMemory`
  is decided at about 656 and `returnText: true` is added at about 761 INSIDE the HTTP send, so `runOwnProcess` must
  take the params from a line moved above the branch; `takeTexts(state, inMemory)` (about 808) takes a
  `WorkerJobState`, so the `done` frame is wrapped as `{ status: "done", result }`; the guard at about 816 and
  `sealTexts` (about 838) then apply unchanged; (3) `apps/library-service/src/state.ts`'s `workerClientFor` (about
  133) takes `(Client, worker, repo, index)`, not a provider: the launcher goes through `WorkerProvider` and
  `defaultWorkerProvider`'s `clientFor` (about 138-150); (4) `destroy-jobs.ts` holds the merged retry owner; you do
  not change that file. Trust the code over the design's line numbers; where the design and the code disagree in
  SUBSTANCE beyond these points, STOP and report.
- The helper as BUILT in stage S1: `services/media-worker/ao_worker/one_job.py` (its docstring is the line protocol)
  and stage S1's report `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R29-S1-report.md`. Two things differ
  from the design: the request line MUST hold `"parent": <the engine's process id>` (a request without it is refused;
  on Linux the helper ends itself when its real parent is another process), and an input that ends partway through
  the request line makes the helper exit with code 70. The fixture script
  `packages/library/tests/fixtures/fake-speech/ao-worker` now runs the helper for the single argument `--one-job`.
  Stage S1 is under adversarial review while you build; you do NOT change any file of stage S1 (if you find a fault
  in it, write it into your report).
- The probe report `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R29-S0-probes.md`: PP4 passed (a child
  started the way `startWorker` starts the worker sees only its three pipes). Start the helper the same way.

## The coordinator's rulings (they complete the design; where they differ from it, they hold)
- **One transcription at a time:** `TRANSCRIPTION_SLOTS = 1`, built here (the owner's decision). The test K18
  asserts 1, and the design's mutation M17 reads "two slots". A second transcription waits as queued, with the
  words the app already has. The design's stage 4 does not exist.
- **Every project, encrypted or not,** runs its transcriptions in a helper (one path).
- **The helper is killed at once:** SIGKILL on POSIX; no grace, no "please stop" first. At a lock, a cancel, a
  destruction of its recording, and the library's close.
- **The worker's old HTTP transcription path stays** in the worker and its tests; the app's service and command line
  use the new path (K22 and the mutation M18 pin that).
- **Not built here:** the lock route's wait (`routes/projects.ts` is NOT changed, and `lockSettled` in `state.ts`
  with the tests K21, K21b, K21c belongs to stage 3; the client's `processesEnded` and `settledFor` ARE built here,
  with their own tests, and `settledFor` covers every job of the project that the client runs, not only
  transcriptions); the cancel-after-done fix in the long-lived worker; a warm spare process; anything in `destroy-jobs.ts`,
  `tmp-registry.ts`, `repo/*`, `packages/ui/*`, the worker's Python.
- **No sentence a person sees is added or changed.** A helper that ends by itself shows the existing "The
  transcription could not be finished, and nothing was saved. Try again." (`transcriptions.ts` about line 50); a
  cancel and a lock show the existing sentences beside it. If you find you need another word, STOP and report.
- **The helper's standard error** is drained into a short tail and the log callback as the design says; it must
  never reach a screen, an HTTP answer or the audit log, and the tail is never written with a transcript's words
  (the helper logs counts only; your code must not add the request or a frame's `result` to any log line).

## Tests first
The design's G.2 lists K1 to K25 with what each catches; build them in `packages/library/src/fr828-own-process.test.ts`
with the stand-in program the design describes, plus the service's and the end-to-end tests of stage 2. Write each
test, run it, and SEE IT FAIL for the right reason before the code that makes it pass (keep the failing logs). No
test may depend on a fixed sleep to pass on a busy machine: wait on events and bounds.

## Run (FOREGROUND only, one command at a time, each under ten minutes; raise the tool call's own time-out)
Logs go to `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29/S2-<n>.log`.
- One file at a time: `cd <worktree>/packages/library && nice -n 10 pnpm exec vitest run <file> > <log> 2>&1; echo "exit $?"; cd /home/user/AlexandrineOxiana`
  (the same in `apps/library-service` and `apps/cli`). Never pass `--testTimeout`.
- At the end: the typecheck and the lint of each package you touched; every existing test file that starts a
  worker client or names `worker-client` (find them with grep: at least the `fr825-*`, `fr828-*`, `fr834-*`,
  `fr837-*`, `transcription*` and `worker-client*` test files of `packages/library/src`, and the service's
  `fr825-service-lock.test.ts` and transcription route tests), each as its own command. Do NOT run
  `packages/library/src/repo/lock-mid-read.test.ts` (it takes longer than ten minutes here).
- End-to-end tests (the `e2e` folder) are not run by you unless one single spec of stage 2 runs in under ten
  minutes with what is already built in the worktree; say exactly what ran and what did not.
- Read logs with the Read tool, grep or tail. Never pipe into `rev` or `head`. Other agents run tests on this
  machine: a test that fails only by a time-out is run once more before you call it a failure, and you say so.

## Rules that bind you
- Work only in that worktree; `git -C` and absolute paths; if you `cd`, `cd` back to `/home/user/AlexandrineOxiana`
  in the same command. Never `git stash`. Never push. Never touch another worktree or branch or anything under
  `/home/user/AlexandrineOxiana/docs/`.
- A command that a permission check refuses is not tried again in another spelling or with another tool: report it.
- The scratch folder is shared: remove only files you created, by exact name, never a wildcard; if a removal is
  refused, leave the files and say so. Every helper process your tests start is ended by the test itself, also when
  the test fails; at the end `pgrep -f one-job` (and of your stand-in's name) must show none of yours.
- Every change to the library stays governed, audited and crash-safe through the transaction marker (the project's
  ruling R26); you add no new kind of journal line and no new field (design D.6).
- No download from the network. No new dependency.
- No model name of an AI assistant in any file or commit message apart from the commit trailers below.
- Commits on `r29-s2-own-process`, as the design's stage 2 says: (1) the launcher `job-process.ts` with its tests;
  (2) the client (`worker-client.ts`) with its tests; (3) the wiring of the service and the command line with
  theirs. Each message says in plain words what changed and ends with exactly these two lines:
  (the co-author trailer line is in the working copy of this brief)
  Claude-Session: https://claude.ai/code/session_01JfZFTcXP1442Jh7BrkG3hS
- If the work turns out much larger than the design's size for stage 2 (about 450 product lines and 1,250 test
  lines), or a commit cannot be made to pass alone, STOP at a clean commit and report what is left.

## Report
Write `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R29-S2-report.md`: what you built file by file with
line counts; the exact order of what happens at a lock, a cancel, a destruction and a close, with the lines; each
test with what it asserts and the message it failed with first; which mutation of the design's section H each guard
is covered by; the results (counts, durations, slowest test) of every run; every place where the code differed from
the design and what you did; everything you are unsure of; `git status --short` (must be empty) and
`git log --oneline -5`.
Your final message is short: done yes/no, the new head, the report's path, the test results in one line, what is
uncertain. No file dumps.

The project's owner said yes to this change on 8 December (each transcription in a process of its own; one
transcription at a time; the lock waits up to two seconds). The coordinator sends you.
