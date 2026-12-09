# Brief: round 29, stage S4 — after "Lock project", the working copies of that project's jobs are OVERWRITTEN WITH ZEROS, not only deleted (FULL process: you are the builder)

You build one stage of a larger change in a desktop research app ("amanuensis": a local-first research workbench for
social scientists; pnpm monorepo, Node 22, TypeScript strict, ESM, Vitest, with a Python 3.13 media worker). You have
no earlier context; this brief and the papers it names are your whole task. A fresh adversarial reviewer will attack
your work afterwards with planted faults, so every guard you write needs a test that fails without it, and every new
test is written and SEEN TO FAIL (by an assertion) before the code that makes it pass.

## Why
While a job (a transcription, the text recognition of a scan, a video's viewing copy) works on a file of an ENCRYPTED
project, a decrypted working copy lies in the job's folder under the library's `.tmp`. When the person presses "Lock
project", the engine removes that folder's names at once and puts an empty file in its place (so nothing can be
written there again). But a removed file's bytes stay on the disk until something else overwrites them. The owner's
rule (Ruling R882, "Part 0"): what a lock removes is overwritten with zeros where the app can do so. The design: at the
lock, BEFORE the names are removed, the engine opens the folder's files (synchronously, a bounded number); it then
removes the names as today; and 2 seconds after the lock it writes zeros through the open descriptors (into files no
name reaches any more) and closes them. A destruction of raw data in the same project waits for that zeroing (at
most 2 seconds, then fails once with the app's existing general sentence, nothing changed). The lock's own answer
never waits for the zeroing.

## Where
- Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/kg-22`. Check first: `git -C <worktree> status --short`
  is empty. Then make your branch: `git -C <worktree> checkout -b r29-s4-held-copies f71f98b` and check
  `rev-parse --short HEAD` gives f71f98b (that commit holds stage S2: each transcription in a helper process of its
  own, which the engine kills inside the lock; and round 28's `fr-833-index-log` and `fr-837-overwrite-retry`). If
  anything differs, STOP and report.
- The worktree has `node_modules` for this lock file. If a first test run says a package is missing, run
  `pnpm install --frozen-lockfile --offline` there once; nothing else is installed or downloaded. It has NO Python
  environment for the media worker: a test that needs the real worker's Python (for example K20 in
  `fr828-own-process.test.ts`) cannot pass here; do not try to make one, note such tests in your report.

## What to read (in `/home/user/AlexandrineOxiana/docs/review/final-review/`)
- `design-FR828R882.md`, the design: A (the fault and the facts), B, C.0 to C.4 and C.6, D, F (the tests W1 to W16
  and the unit tests), G (the mutations), H, I, J. NOT yours: C.5 (`destroy-jobs.ts`), W10, W11, M14, M15 (the next
  stage, S5).
- `design-FR828R882-judge.md`, the judge's paper: findings F2 to F6 and F9 to F11 (F1 and F7 belong to S5).
- The coordinator's rulings, which OVERRIDE the design wherever they differ: `task-R29-rulings-2.md` Part 2 (P0-1 to
  P0-8 and "Builder instructions") and `task-R29-rulings.md` Part 3; `task-R29-ruling-sheet.md` section 2 (the
  reasons) and section 6 ("What no longer fits the code": the design's line numbers are old; find each place by its
  name in today's code, not by its number).
- The code as it is at f71f98b: `packages/library/src/fs/shred.ts` (FR-833's `openForOverwriteSync`,
  `overwriteDetachedSync`, the identity and link-count checks), `packages/library/src/worker-client.ts` (`runClaimed`,
  `onLock`, `holdPlace`, `releasePlace`, `heldTemp`, `LOCK_CANCEL_BOUND_MS`, `close()`, the helper process's kill in
  `onLock`, `exitTail`), `packages/library/src/retention.ts` (`destroyRawPlanned`, `attemptOnce`, `endJobsOn`, its
  `watchClose`), `apps/library-service/src/errors.ts` (how an unknown error becomes the general sentence), and the
  test harnesses `packages/library/src/fr825-worker-lock.test.ts` and `packages/library/src/fr828-own-process.test.ts`
  (the stand-in launcher) that your tests reuse.

## What to build — the design's stages 1, 2 and 3, WITH these rulings (each overrides the design's text)
1. **ONE timer (P0-1; judge F5).** The zeroing of an entry starts at `cut.at + LOCK_CANCEL_BOUND_MS` and nowhere
   else, except the library's close (the drain starts what has not started). There are NO `writerEnded` hooks and no
   `lockOwn` handle: `add` returns nothing the caller must keep. The tests W4 and W4c and the mutations M5 and M7 are
   NOT built. W4b stays, renamed to say "the zeroing starts at the bound, not inside the lock" (it also covers M5).
2. **ONE call that holds, removes and registers and NEVER throws (judge F4).** `lock-overwrites.ts` exports one
   function, for example `holdRemoveAndOwn(path, remove, meta)`: it opens the files (bounded), runs the removal it is
   given (`remove`: for the worker client, today's `holdPlace(tmp)`), registers the entry with its timer, and if
   anything inside fails it closes every descriptor it opened and still runs the removal (the names MUST go, whatever
   happens to the hold: the lock's promise of today is never weakened). `onLock` calls it in ONE line in place of
   today's `holdPlace(tmp)`, after the helper's kill.
3. **Largest first under the cap (judge F2; first rulings).** The walk collects the regular files with their sizes
   first and opens the LARGEST first, up to the cap, so that the decrypted input copy is never among the files that
   are only deleted. W12 gets the judge's extra assertion (20 small files in `out/`, the cap at 8: the big `in/` copy
   is among the zeroed ones).
4. **The caps (P0-3):** 64 open files for one folder, 512 for the whole process; the rest is deleted plainly, as
   today. Both are exported constants.
5. **The destruction's wait is keyed by the project's id ALONE (P0-8; judge F3):**
   `overwritesSettled(projectId, untilMs)`. The library's root stays only for the close's drain.
6. **A copy that could not be held or could not be zeroed does not stop anything (P0-4):** it is COUNTED (files
   beyond the cap or refused at the open; zeroings that failed), the descriptor is closed, and ONE line goes to the
   app's log through the way the engine already logs (find how `worker-client.ts` or `destroy-jobs.ts` writes a log
   line; if the library has no such way that reaches the app's log, do NOT invent one: keep the counts readable
   through a test seam and say so in your report). The line holds numbers only: no path, no file name.
7. **The destruction (P0-6):** in `retention.ts`, right after `endJobsOn(...)` of an attempt and before the change:
   `overwritesSettled(projectId, Date.now() + LOCK_CANCEL_BOUND_MS)`; if anything is still pending, throw an internal
   error BEFORE the change (nothing changed, no certificate, no audit entry; the attempt loop must NOT take it for a
   stale plan and try again: check that). The service then answers with its existing general sentence; you add NO
   sentence a person can see, anywhere.
8. **The close (P0-5) and the judge's F9:** at the library's close the drain starts every entry of that library
   that has not started and waits at most `LOCK_CANCEL_BOUND_MS`; what is not done then goes on in the background
   and is lost at a quit (a quit counts as a crash for what is left; nothing to build for it). The code comment of
   the drain says truly why it may start early: the close has ended the helper processes; a job on the long-lived
   worker's HTTP path may still be alive (an accepted, listed limit).
9. **The judge's four test fixes (F6):** W2 and W3 also hold a second ordinary file in the same folder and assert
   that it reads zeros (so they cannot pass when nothing is ever written); W1b takes the order "kill, hold, removal"
   from test seams (`lockOverwriteSeams.onHold` and the stand-in launcher's recorded kill), not from a spy on an ESM
   export; W13 asserts `heldCount() === 0` and that no entry of `/proc/self/fd` points at the test files' inodes (not
   a total count); W14 asserts that no entry under the CHILD's `/proc/self/fd` points at the held file's inode.
10. **NOT built here (P0-2):** Bulk Import's unpacked archive at a lock stays a plain removal. Do not touch
    `import/bulk`. NOT built here either: anything in `destroy-jobs.ts` (stage S5), and the lock ROUTE's wait
    (`lockSettled`, stage S3, on another branch): nothing of yours may be awaited by `lockProject`, by
    `processesEnded` or `settledFor`.
11. **Windows:** `process.platform === "win32"` opens nothing and removes as today (W16).
12. **W5b (the lock's answer does not wait for the zeroing)** goes into a NEW service test file of its own,
    `apps/library-service/src/fr828-service-lock-overwrite.test.ts` (another branch is adding tests at the end of
    `fr825-service-lock.test.ts` right now: do not edit that file). It asserts that with a zeroing held for ever
    (`beforeFill`) the lock route answers within 2 seconds plus a small margin (on this branch it answers at once; on
    the joined build it may take up to 2 seconds).

Files: `packages/library/src/fs/shred.ts` (add `holdTreeForOverwriteSync` and `overwriteDetached`),
`packages/library/src/lock-overwrites.ts` (new), `packages/library/src/worker-client.ts` (`onLock`'s one line, the
close watch; as few lines as you can: other branches change this file), `packages/library/src/retention.ts` (the
wait). Tests: `packages/library/src/fr828-lock-overwrite.test.ts` (new: W1, W1b, W2, W3, W4b, W5, W6, W7, W8, W9, W12,
W13, W14, W15, W16), the unit tests the design names beside FR-833's in
`packages/library/src/fs/fr851-overwrite-opens-what-was-checked.test.ts` (if that file is edited by you only at its
end, fine; otherwise put yours in a new file beside it), and the new service file for W5b. No other product file. If
you find you must touch another file, STOP that part and report why.

## Mutations (after everything is green)
Each alone, restored with `git -C <worktree> checkout -- <file>` after its run; note for each: caught by which test,
by an ASSERTION or only by a time-out, or NOT caught. The design's M1, M2, M3 (both halves), M4, M6, M8, M9, M10, M11
(both halves), M12, M13 (both halves), M16, M17 (both halves), M18, M19; and these: the removal skipped when the hold
throws (a seam makes the hold throw: the names must still go); the walk opening in directory order instead of largest
first; the per-process cap ignored (only the per-folder cap kept); the wait keyed by the root again; the wait placed
after the change; the error taken for a stale plan (the attempt loop tries again); the timer started at the lock
instead of the bound; the drain closing descriptors without zeroing; the log line carrying a path.

## Rules for every command (the project owner's standing rules; they bind you)
- Work ONLY in the worktree named above, on branch `r29-s4-held-copies`. Use `git -C` and absolute paths; if you `cd`
  into a folder, `cd /home/user/AlexandrineOxiana` at the end of the same command.
- Tests run in the FOREGROUND only, single test files, one command at a time, at `nice -n 10`, each run under ten
  minutes (raise the tool call's own time-out), with `ORT_DISABLE_TELEMETRY=1` in the environment. Example:
  `cd /home/user/AlexandrineOxiana/.claude/worktrees/kg-22/packages/library && ORT_DISABLE_TELEMETRY=1 nice -n 10 pnpm exec vitest run src/fr828-lock-overwrite.test.ts > /tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29/S4-<n>.log 2>&1; echo "exit $?"; cd /home/user/AlexandrineOxiana`
- No whole suites. Do NOT run `packages/library/src/repo/lock-mid-read.test.ts`. Never pass `--testTimeout`: the
  package's own time-outs count. Test output goes to a log file and is read with the Read tool, `grep` or `tail`;
  NEVER pipe anything into `rev` or `head`.
- Other agents run tests on this machine at the same time: a test that fails only by a time-out is run once more
  before you call it a failure, and you say so. Timing assertions of yours must hold on a slower, loaded machine
  (the builds run on such machines, not as root): say for each bound in milliseconds why it is safe and still bites.
- Never `git stash`. Never push. Never touch another worktree or branch. Never edit anything under `docs/`. No
  download, no new package.
- A command that a permission check refuses is NOT tried again in another spelling or with another tool: report it
  and go on without it.
- The scratch folder `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29`
  is shared: your files there start with `S4-`; remove only files you created yourself, by exact name, never with a
  wildcard; if a removal is refused, leave the files and say so. Change no other file there.
- Every process you start is ended by you; at the end no process of yours is left, and the transcription slot and
  the lock-overwrite registry are empty after each test (check it in `afterEach`, loudly).
- No sentence a person sees on a screen is added or changed. No model name of an AI assistant in any file or commit
  message. Plain sentences in everything you write.

## Run at the end (each a single command, logged)
`src/fr828-lock-overwrite.test.ts`; the shred unit test file(s) you touched or added; `src/fr825-worker-lock.test.ts`;
`src/fr828-own-process.test.ts` (note which tests need the missing Python environment); every `src/fr834-*.test.ts`
and `src/fr837-*.test.ts` file (one command per file); `src/fr833-*.test.ts` if such files exist; in
`apps/library-service`: your new service file and `src/fr825-service-lock.test.ts`; the typecheck of
`packages/library` and of `apps/library-service`.

## Commits
Three, in the design's order (stage 1: `shred.ts` and `lock-overwrites.ts` with their unit tests; stage 2: the worker
client and W1 to W5b, W9, W12 to W16; stage 3: the destruction's wait and W6 to W8). Each message starts
"FR-828 Part 0: " and ends with exactly these two trailer lines:
  (the co-author trailer line is in the working copy of this brief)
  Claude-Session: https://claude.ai/code/session_01JfZFTcXP1442Jh7BrkG3hS
At the end `git -C <worktree> status --short` is empty.

## Report
Write `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R29-S4-report.md`: what you built, file by file, with
the exact order of steps inside `onLock` and inside the one hold-remove-own call (and what happens at each step that
can fail); each of the twelve rulings above: done / done differently (why); each test with its first failure (the
assertion's words) before the code, and its measured times; the mutation table; the final runs with counts and log
names; where the code differs from the design; product and test line counts; how the counts of point 6 reach a log
(or that they do not); every timing bound and why it is safe; what you are unsure of; where an adversarial reviewer
should attack first.

## Who asked for this
The project's owner approved this change and the full process for it on 8 December 2026 (the lock may wait up to 2
seconds; the destruction's bound is 2 seconds, then it fails once with the existing sentence). The coordinator (who
wrote this brief) sends you. This brief is your whole task.

## Your final message (short, plain sentences, no file dumps)
The new head and the three commits; what was built in a few lines; the test counts; the mutations NOT caught; where
you departed from the design or a ruling; anything you stopped at; what you are unsure of; whether the worktree is
clean and no process is left; the report's path.
