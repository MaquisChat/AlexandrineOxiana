You INVESTIGATE one test failure in a desktop research app ("amanuensis": a local-first research workbench for social scientists; pnpm monorepo, Node 22, TypeScript strict, ESM, Vitest; the engine in packages/library, the local service in apps/library-service). You have none of the coordinator's context: this brief is your whole task. You change NOTHING for good: you read, run, add temporary logging or probes and put everything back, and you write a report. You do not fix anything.

WHAT HAPPENED. A whole verification of a trial join (several finished work branches merged for the next test build) was green except ONE test, ONCE, in the step that runs some test files as the system user `nobody` (`pnpm test:nonroot`, script scripts/test-nonroot.mjs):
  apps/library-service/src/server.test.ts > "review round 4: stopped work, in-flight changes, refusals, resumes (R108)" > "batches being resumed are in the work registry: a move's quiesce waits for them and pauses them"
  AssertionError: expected 5 to be 20
That is the test's LAST line: after a folder import of 20 PDFs was cancelled at 2, resumed (with a 300 ms delay put before the resume), and the library MOVED while the batch ran, the batch's state was "finished" (the line before passed) but the project held only 5 sources, not 20. The same test passed in the main run (as root) minutes earlier, and the step passed in three reruns on the same tree. Output of the failed run: /tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/verify-r30-trial2-nonroot.out.

THE QUESTION (answer it with evidence): is this
 (a) a flaw of the TEST only (it reads too early, or its own stand-ins race), the product being right; or
 (b) a fault of the PRODUCT (an import batch that says "finished" although files were not imported, around a library move and a resume) that is OLDER than the trial join; or
 (c) a fault the trial join brought in (a regression)?
A batch that reports "finished" with 15 of 20 files missing would be a real fault for a researcher, so do not settle for "flaky" without the mechanism.

WHERE.
- The trial tree: /home/user/AlexandrineOxiana/.claude/worktrees/kg-join (branch `r30-trial`, head 97d161d, clean, installed).
- The base before the joined branches: /home/user/AlexandrineOxiana/.claude/worktrees/fr-832 (detached at f71f98b, clean, installed). `git -C /home/user/AlexandrineOxiana diff f71f98b 97d161d -- apps/library-service/src packages/library/src` shows what the join added (among it: apps/library-service/src/state.ts +32 lines; packages/library/src/worker-client.ts, lock-overwrites.ts, destroy-jobs.ts, fs/shred.ts).
- Check first in each: `git -C <worktree> rev-parse --short HEAD` (97d161d / f71f98b) and `status --short` empty; if not, STOP and report.

HOW TO GO ABOUT IT.
1. Read the test (apps/library-service/src/server.test.ts: the test named above, its helpers `holdBatch`, `batchState`, `pdfFolder`, `start`, `openNewLibrary`), then the product path it drives: the import batch and its resume (`resumeBatches`, `resumeBatch`, the bulk importer), the work registry (`workKinds`, `drainWork`, `idle`), the library move and its quiesce (pause, move, resume in the moved copy) in apps/library-service/src (state.ts, server.ts and what they call) and packages/library/src. Form a hypothesis of how "finished" and "5 of 20" can be true together (for example: the batch is marked finished when it was paused for the move; the resumed run reads its record from the old place; `idle()` returns before the resumed batch has run; the sources are read from another copy; a cancel flag left set).
2. Measure how often it fails: run ONLY that test many times, on the trial tree and on the base, as root and as `nobody` (see the commands). Aim at 40 runs per tree at least where a run is short; stop early on a tree once you have three failures there. Say the counts.
3. If it fails rarely, make it fail more often to see the mechanism: temporary logging in the product or the test, a temporary delay at the suspected point, load beside the run (`nice` and a busy loop of your own that you end). Every temporary edit is put back with `git -C <worktree> checkout -- <file>` and `status --short` checked.
4. Decide between (a), (b) and (c), and say how sure you are and what would settle it if you are not.

COMMANDS (FOREGROUND only, one command at a time, each under ten minutes; raise the tool call's own time-out; logs to /tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29/MOVE-<n>.log):
- As root, one test: cd <worktree>/apps/library-service && ORT_DISABLE_TELEMETRY=1 nice -n 10 pnpm exec vitest run src/server.test.ts -t "batches being resumed are in the work registry" > <log> 2>&1; echo "exit $?"; cd /home/user/AlexandrineOxiana
- As `nobody`: read scripts/test-nonroot.mjs and use the SAME way it does (setpriv, a private HOME and temporary folder owned by nobody, `--configLoader runner`), for that one test; it must change nothing in the repository. If you cannot do this cleanly for one test, run `pnpm test:nonroot` from the worktree's root instead (a few minutes per run) and say so.
- A loop of runs is one command with a `for` loop that stays under ten minutes; count passes and failures from the logs.
- Never pass a time-out flag of your own to a test runner. NEVER pipe anything into rev or head. Do NOT run a package's whole suite. Start no Python of the media worker; every run carries ORT_DISABLE_TELEMETRY=1.

Standing rules of the project's owner (they bind you):
- Work ONLY in the two worktrees named above. You commit NOTHING. Use git -C and absolute paths; if you cd into a folder, cd back to /home/user/AlexandrineOxiana in the same command.
- Never git stash. Never push. Never touch another worktree or branch. Never edit anything under docs/. No download, no new package.
- A command that a permission check refuses is NOT tried again in another spelling or with another tool: report it and go on without it.
- The scratch folder is shared: your files there start with `MOVE-`; remove only files you created yourself, by exact name, never with a wildcard; if a removal is refused, leave them and say so. Change no other file there.
- Every test works only inside its own temporary folder. Every process you start is ended by you; at the end no process of yours is left, and both worktrees are clean at their heads.
- No model name of an AI assistant in any file. Plain sentences in everything you write.

WRITE /home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R30-move-resume-report.md: the answer (a), (b) or (c) in its first lines and how sure; the mechanism, step by step, with the lines of code; the counts of runs (tree, user, passes, failures); what you changed temporarily and that it is put back; if the product is at fault: what a fix must do and which test would pin it; if the test is at fault: what the test must wait for instead; what you could not find out.

WHO ASKED FOR THIS: the project's owner approved this round of work and its verification on 8 December 2026. The coordinator (who wrote this brief) sends you and rules on what you find.

YOUR FINAL MESSAGE (short, plain sentences, no file dumps): (a), (b) or (c) and how sure; the mechanism in three sentences; the counts; whether both worktrees are clean and no process is left; the report's path.
