You are the FIXER of one reviewed branch of a desktop research app ("amanuensis": a local-first research workbench for social scientists; recordings and saved pages, some about identifiable people, some in encrypted projects; pnpm monorepo, Node 22, TypeScript strict, ESM, Vitest; the engine in packages/library, a local service in apps/library-service). You did not build it and you did not review it. You have none of the coordinator's context: this brief is your whole task.

THE BRANCH. Round 29, stage S4: a lock overwrites the working copies of the jobs it cuts. When an encrypted project is locked, each of its running jobs is cut and its work folder (which can hold a decrypted copy of a recording) is removed. Before stage S4 the folder's files were only deleted. Stage S4 opens the files first ("holds" them), removes the names, and later writes zeros through the open descriptors, but only into files that no name reaches any more (link count 0), and closes them. The pieces: `holdTreeForOverwriteSync` and `overwriteDetached` in packages/library/src/fs/shred.ts; the new packages/library/src/lock-overwrites.ts (`holdRemoveAndOwn`, one timer per entry at the cut's time plus the bound, `drain(root)` for a library's close, `overwritesSettled(projectId, untilMs)` for a destruction's wait, the caps 64 per folder and 512 in all, a line of numbers on standard error when something was not held or not zeroed, the test seams `lockOverwriteSeams`); the call in packages/library/src/worker-client.ts (`onLock`, and `watchClose` which registers one drain per library); the wait in packages/library/src/repo/retention.ts (or where `overwritesSettled` is called: find it with grep).
Worktree: /home/user/AlexandrineOxiana/.claude/worktrees/kg-22 — branch `r29-s4-held-copies`, head 317bf09, three commits on base f71f98b (`git -C <worktree> diff f71f98b..HEAD`).

READ FIRST, in full: the adversarial review /home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R29-S4-review.md (findings S4-F1 to S4-F12, its mutation table in section 8, its questions Q1 to Q6); the builder's report task-R29-S4-report.md in the same folder; the change itself. The reviewer's scratch files (mutation scripts `S4-rev-mut.py`, `S4-rev-mut.sh`, logs) are in /tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29 with names that start with `S4-rev-`: read them, copy from them, change none of them.

The review's verdict is READY WITH FIXES, nothing Critical. The product code's behaviour stays as built. Your work is tests, comments, and nothing else, as ruled below.

THE COORDINATOR'S RULINGS (do exactly these; where a ruling differs from the review's proposal, the ruling counts):

R-1 (finding S4-F1; tests only). The close's drain takes only the entries of ITS OWN library. One unit test with two roots: library A's drain starts only A's entry (B's entry is not started before its own bound: `beforeFill` for B not called), and A's drain does not wait for a held fill of B. The review's mutation R12 (`const mine = [...entries];`: the drain takes every library's entries) must then fail by ASSERTION.

R-2 (S4-F2; tests only). The drain's time limit is asserted, not left to a test time-out: in the unit test of the close's drain and in W9, the awaited drain and the awaited `lib.close()` are raced against a timer of the bound plus 1 000 ms and the test asserts that the answer is not the timer's. The review's mutation R21 (the drain without a bound) must then fail by ASSERTION in both.

R-3 (S4-F3; tests only). A test that a held descriptor is closed exactly once: as the review proposes (during the fill of a second file, open a fresh file; after the fill that fresh descriptor still reads its own file), or a better way if you find one. The review's mutation R09 (a second close in the fill's `finally`) must then fail by ASSERTION.

R-4 (S4-F4; tests only). In W5 the absolute limit on the lock's synchronous part (`expect(lockMs).toBeLessThan(100)`, line 675 of packages/library/src/fr828-lock-overwrite.test.ts at 317bf09) goes from 100 ms to 1 000 ms. The two lines about the zeroing's pauses stay as they are (`expect(maxGap * 3).toBeLessThan(fillMs)` on line 678, the real guard, and `expect(maxGap).toBeLessThan(100)` on line 679). Show that the builder's mutation M8 (the synchronous fill; see the builder's report) still fails by ASSERTION, and say in your report which test would catch a zeroing that runs inside the lock's own call (W4b should: say whether it does).

R-5 (S4-F5; comments only). (a) The drain's comment says the close "awaited their exits": write what is true (the close waited at most the bound for the job processes' exits). (b) At `watchClose` (worker-client.ts) one comment sentence: a lock that arrives while its library's close is already running registers its drain too late, so its entry has only its timer. No code change, no test.

R-6 (S4-F6; a comment only). The timer stays as built (NOT `unref`ed): a process that would otherwise end stays until the zeroing ran. Say so in the comment at the timer, in one sentence, with the reason. The design's `unref()` is overruled by this ruling.

R-7 (S4-F7; a comment only). The walk is not bounded now. In the comment of `holdTreeForOverwriteSync` one sentence: the walk reads every entry of the folder to sort by size, also beyond the cap (measured by the review: about 126 ms more for 20 000 files). The coordinator lists it for later.

R-8 (S4-F8; tests only). W12 must prove "largest first" by itself: write the decrypted copy AFTER the twenty small files (so that directory order would not reach it under the cap), or assert the order through `beforeFill`. The builder's mutation X2 (directory order) must then fail W12 by ASSERTION.

R-9 (S4-F9; tests only). When a test leaves an entry in the registry, the `afterEach` check names THAT test in its message, then settles the registry (so that the next tests start clean), and only then fails; in the service's test file the removal of the temporary folder runs in a `finally`. If settling needs a new function, it may live ONLY inside the existing test seams object `lockOverwriteSeams` (no new export), and it must close every descriptor it drops. Show with one deliberately leaking test (not committed) that exactly one test fails, with its name in the message.

R-10 (S4-F10; a comment only). In the comment of `holdTreeForOverwriteSync` one sentence: a folder inside the work folder that another program of the same user swaps for a link, between the walk and the open, can make the hold open a file outside the work folder; that file is never written (its link count is not 0 at the write) and is closed at the bound.

R-11 (S4-F11). Nothing to do.

R-12 (S4-F12; a comment only). In the comment of `overwriteDetached` two sentences: the zeros are written over the file's whole size, so a sparse file takes real space while it is zeroed (a full disk is counted as a failed overwrite); and on macOS the sync is fsync(2), not F_FULLFSYNC, so the zeros can stay in the drive's own cache for a moment. The coordinator lists the sparse case for later.

R-13 (the review's mutation R27; tests only). A test that the fill syncs the zeros before the descriptor is closed: in a test file of its own (so that its mock touches no other test), with `node:fs`'s `fsync` replaced by a spy that calls the real one, assert that it was called for the held descriptor after the last write and before the close. Mutation R27 (no `fsync`) must then fail by ASSERTION. If this cannot be done cleanly in this test runner, stop that ruling, say exactly why, and go on with the others.

NOT to do: no change to what the product does (no `unref`, no bound on the walk, no guard for sparse files, no change of a cap, a bound or a sentence); nothing under apps/ except the service's test file named in R-9; nothing in packages/ui; the mutations the review lists as caught only by the older FR-851 tests (R02, R05) need nothing; mutation R10 (harmless) needs nothing.

MUTATIONS (after everything is green; one at a time; restore with `git -C <worktree> checkout -- <file>`; for each note: caught by which test, by ASSERTION or only by a time-out, or NOT caught): R12, R21, R09, R27, M8, X2 as ruled above; and again, to show that nothing was loosened: the builder's M2 (hold after the removal), M3b (the link-count check at the write removed), M6 (no timer), M10 (no wait in the destruction), M13b (the drain closes without zeroing); the review's R01, R11, R13, R15, R20. The exact edits are in the review's section 8 and its script `S4-rev-mut.py`.

RUN AT THE END (each a single command, output to a log file), in packages/library: `src/fr828-lock-overwrite.test.ts`, `src/fs/fr828-held-copies.test.ts`, `src/fs/fr851-overwrite-opens-what-was-checked.test.ts`, `src/fr825-worker-lock.test.ts`, `src/fr828-own-process.test.ts`, `src/fr834-destroy-ends-jobs.test.ts`, `src/fr837-working-copies.test.ts`, your new test file of R-13; in apps/library-service: `src/fr828-service-lock-overwrite.test.ts`, `src/fr825-service-lock.test.ts`; the typechecks of packages/library and apps/library-service (each package's own `typecheck` script). The new test of R-1 and the changed tests are run three times in a row, to show they do not fail by chance.

Standing rules of the project's owner (they bind you):
- Work ONLY in the worktree named above, on its branch. Use git -C and absolute paths; if you cd into a folder, cd back to /home/user/AlexandrineOxiana in the same command.
- Tests run in the FOREGROUND only, single test files, one command at a time, at nice -n 10, each run under ten minutes (raise the tool call's own time-out), with `ORT_DISABLE_TELEMETRY=1` in the environment. Example: cd /home/user/AlexandrineOxiana/.claude/worktrees/kg-22/packages/library && ORT_DISABLE_TELEMETRY=1 nice -n 10 pnpm exec vitest run src/fr828-lock-overwrite.test.ts > /tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29/S4-fix-1.log 2>&1; echo "exit $?"; cd /home/user/AlexandrineOxiana
- No whole suites. Do NOT run packages/library/src/repo/lock-mid-read.test.ts. Never pass --testTimeout: the package's own time-outs count. Test output goes to a log file and is read with the Read tool, grep or tail. NEVER pipe anything into rev or head.
- This worktree has no Python environment for the media worker: one test of `src/fr828-own-process.test.ts` (K20) is skipped for that reason. That is expected. Start no Python of the media worker.
- Other agents run tests on this machine at the same time: a test that fails only by a time-out is run once more before you call it a failure, and you say so.
- Never git stash. Never push. Never touch another worktree or branch. Never edit anything under docs/. No download, no new package.
- A command that a permission check refuses is NOT tried again in another spelling or with another tool: report it and go on without it.
- The scratch folder /tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29 is shared: your files there start with S4-fix-; remove only files you created yourself, by exact name, never with a wildcard; if a removal is refused, leave the files and say so. Change no other file there.
- Every process you start is ended by you; at the end no process of yours is left.
- No model name of an AI assistant in any file or commit message. Plain sentences in everything you write.

COMMITS: one or two (tests; comments). Each message starts "FR-828 Part 0: " and ends with exactly these two trailer lines:
  (the co-author trailer line is in the working copy of this brief)
  Claude-Session: https://claude.ai/code/session_01JfZFTcXP1442Jh7BrkG3hS
At the end `git -C <worktree> status --short` is empty.

WRITE /home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R29-S4-fix-report.md: each ruling: done / done differently (why), with the lines; each new or changed test with its first failure (the assertion's words) under the mutation it is for; every timing bound in milliseconds and why it is safe on a slower, loaded machine and still bites; the mutation table; the final runs with counts and log names; `git diff --stat 317bf09..HEAD`; anything you met outside the rulings (report it, do not mend it); what you are unsure of.

WHO ASKED FOR THIS: the project's owner approved this change and the full process for it (review, a fresh fixer, a second look) on 8 December 2026. The coordinator (who wrote this brief and ruled on the review) sends you.

YOUR FINAL MESSAGE (short, plain sentences, no file dumps): the new head; each ruling in one line (done or not, and how); test counts; mutations NOT caught or caught only by a time-out; anything outside the rulings you met; what you are unsure of; whether the worktree is clean and no process is left; the report's path.
