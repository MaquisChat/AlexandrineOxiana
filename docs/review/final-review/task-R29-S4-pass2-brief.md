You make ONE SMALL PASS (tests and comments only) on a reviewed branch of a desktop research app ("amanuensis": a local-first research workbench for social scientists; recordings and saved pages, some in encrypted projects; pnpm monorepo, Node 22, TypeScript strict, ESM, Vitest; the engine in packages/library). You did not build, review or fix the branch before. You have none of the coordinator's context: this brief is your whole task.

THE BRANCH (round 29, stage S4): a lock overwrites the working copies of the jobs it cuts. When an encrypted project is locked, each running job's work folder (which can hold a decrypted copy of a recording) is removed; stage S4 opens the folder's files first ("holds" them), removes the names, and later writes zeros through the open descriptors (only into files with link count 0), syncs and closes them. The pieces: packages/library/src/lock-overwrites.ts (`holdRemoveAndOwn`, one timer per entry, `fill`, `drain`, `overwritesSettled`, `entryCount`, `heldCount`, the test seams object `lockOverwriteSeams` with its test-only member `settle`); `overwriteDetached` in packages/library/src/fs/shred.ts; `watchClose` in packages/library/src/worker-client.ts.
Worktree: /home/user/AlexandrineOxiana/.claude/worktrees/kg-22 — branch `r29-s4-held-copies`, head 41b6968. Check first: `git -C <worktree> rev-parse --short HEAD` gives 41b6968, the branch is `r29-s4-held-copies`, `status --short` is empty; if not, STOP and report.

READ FIRST: the second look's report /home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R29-S4-second-look.md (findings S4L-F1 to S4L-F7; its sections 3, 4 and 10; its mutations L01 to L12); the whole of packages/library/src/lock-overwrites.ts; the test files packages/library/src/fr828-fill-syncs-and-closes-once.test.ts (whole) and packages/library/src/fr828-lock-overwrite.test.ts (its helpers, its `afterEach`, the unit tests of the first `describe`, W12). The second look's scripts and logs are in the scratch folder /tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29 under names starting `S4-look-` (read them, copy from them, change none).

THE COORDINATOR'S RULINGS (do exactly these). The product's behaviour does not change: product files change in COMMENTS only; `settle` itself is not changed.

L-1 (finding S4L-F1; tests only). "Each held descriptor is closed exactly once" must hold for BOTH kinds of close. In packages/library/src/fr828-fill-syncs-and-closes-once.test.ts the mock of `node:fs` spies `closeSync` too (as it spies `close`: calling the real function, keeping its own properties), and for each held descriptor the test counts the calls of `close` PLUS `closeSync` on that number between the clearing of the spies and the end of the zeroing: exactly 1. In the order test, "the first close" is the first of either kind, and it comes after the sync. The second look's mutation L04 (in `fill`'s `finally`, after `await closeFd(fd)`, add `try { closeSync(fd); } catch {}`) must then fail by ASSERTION; the older mutations R09 (a second `close` through the callback API) and L04b (a second close through `giveUp`) must still fail by assertion. SAY in your report every caller of `closeSync` that can run in that window in the test's process (the hold, the removal, `giveUp`, Node's own `writeFileSync`/`rmSync`: which of them go through the exported `closeSync` the spy replaces), and why none of them can be counted for a held descriptor's number by mistake; if one can, make the test safe against it and say how. Run the file fifteen times at the end: fifteen passes.

L-2 (finding S4L-F7; tests only). ONE committed test of the test-only member `lockOverwriteSeams.settle`, in packages/library/src/fr828-lock-overwrite.test.ts: (i) OUTSIDE tests it does nothing: with `process.env.NODE_ENV` set to another value only around the ONE call of `settle` (put back in a `finally`; the other seams may be read only under "test", so nothing else runs in that window), an entry not yet started is left as it is: `entryCount()` and `heldCount()` unchanged, its descriptors still open; (ii) under "test" it drops that entry: every descriptor the entry held is CLOSED (prove it in a sure way and say which: for example the numbers taken through the existing `onHold` seam and `fstatSync` throwing EBADF right after the synchronous call, before anything else can reuse a number), a waiter on `overwritesSettled(<project>, …)` started BEFORE the call answers `{ pending: 0 }` promptly, `entryCount()` and `heldCount()` are 0, and the entry's own timer never fires (after its bound has passed, `beforeFill` was not called; give the entry a short bound for that). The second look's mutations L01 (the `testing()` guard removed), L02 (`settle` does not close what it drops) and L12 (the waiters not released) must EACH fail this test by assertion. L03 (the held count set to 0 also when entries are left): add a second case that catches it ONLY if it is cheap and stable (one entry whose fill is held through `beforeFill`, one not started: after `settle` the held count is the held fill's, not 0); if not, say so and leave it.

L-3 (findings S4L-F2, F4, F5, F6; comments only). Replace exactly these sentences (keep each file's line width and comment style):
 (a) packages/library/src/lock-overwrites.ts, at the timer in `own`, the two comment lines that start "The timer is NOT unref'ed (ruled)" become:
   // The timer is NOT unref'ed (ruled): a process that ends because its event loop runs empty stays alive until the
   // zeroing has run (an unref'ed timer would let it end with the decrypted copy un-overwritten). The service does not
   // end that way: it ends by `process.exit` after its library's close, so there only the close's drain, which waits at
   // most the bound, zeroes what is left.
 (b) packages/library/src/fs/shred.ts, comment of `overwriteDetached`, the two lines that start "On macOS Node's fsync asks for F_FULLFSYNC" become:
   * On macOS Node's fsync asks for F_FULLFSYNC (the drive's own cache is flushed too); where the file system refuses
   * that, it falls back to F_BARRIERFSYNC and then to a plain fsync, after which the zeros can stay in the drive's cache
   * for a moment.
 (c) packages/library/src/worker-client.ts, comment of `watchClose`, the sentence that starts "A lock that arrives while" becomes:
   A lock that arrives while its library's close is already running is not taken by that close (the close's drain took
   its list of entries when it started, and a drain registered now comes too late to be run), so its entry has only its
   timer.
 (d) packages/library/src/fr828-lock-overwrite.test.ts, W12's comment: "so that no order of the directory's entries is also the order by size" becomes "so that neither the order in which the files are made nor its reverse is the order by size".

L-4 (finding S4L-F3). NOT built: the `afterEach` check stays as it is.

NOT TO DO: no change to what the product does; no change to `settle`, to a cap, a bound or a sentence a person sees; nothing under apps/ or packages/ui; no other test loosened (list every test line you remove or change and what stands in its place).

MUTATIONS (after everything is green; one at a time; restore with `git -C <worktree> checkout -- <file>`, `status --short` checked after each; for each note: caught by which test, by ASSERTION or only by a time-out, or NOT caught): L04, L04b, R09, L01, L02, L03, L12 as ruled above; and again, to show nothing was loosened: R27 (no `fsync`), R12 (the drain takes every library's entries), M8 (the synchronous fill). The exact edits are in the second look's and the earlier fixer's scripts (`S4-look-…`, `S4-fix-mut.py`) in the scratch folder.

HOW TO RUN (FOREGROUND only, one command at a time, each under ten minutes; raise the tool call's own time-out; logs to /tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29/S4-pass2-<n>.log):
- One test file: cd /home/user/AlexandrineOxiana/.claude/worktrees/kg-22/packages/library && ORT_DISABLE_TELEMETRY=1 nice -n 10 pnpm exec vitest run src/fr828-lock-overwrite.test.ts > <log> 2>&1; echo "exit $?"; cd /home/user/AlexandrineOxiana
- RUN AT THE END: in packages/library `src/fr828-fill-syncs-and-closes-once.test.ts` (fifteen times), `src/fr828-lock-overwrite.test.ts` (three times), `src/fs/fr828-held-copies.test.ts`, `src/fs/fr851-overwrite-opens-what-was-checked.test.ts`, the package's own `typecheck` script; in apps/library-service `src/fr828-service-lock-overwrite.test.ts` (same command form there). Do NOT run a package's whole suite. Do NOT run packages/library/src/repo/lock-mid-read.test.ts. Never pass a time-out flag of your own to a test runner. NEVER pipe anything into rev or head. A test that fails only by a time-out is run once more before you call it a failure, and you say so (other agents run tests on this machine). Start no Python of the media worker.

Standing rules of the project's owner (they bind you):
- Work ONLY in the worktree named above, on its branch. Use git -C and absolute paths; if you cd into a folder, cd back to /home/user/AlexandrineOxiana in the same command.
- Never git stash. Never push. Never touch another worktree or branch. Never edit anything under docs/. No download, no new package.
- A command that a permission check refuses is NOT tried again in another spelling or with another tool: report it and go on without it. If the commit itself is refused, leave the change in the worktree uncommitted, write your report, and say so in your final message.
- The scratch folder is shared: your files there start with `S4-pass2-`; remove only files you created yourself, by exact name, never with a wildcard; if a removal is refused, leave them and say so. Change no other file there.
- Every process you start is ended by you; at the end no process of yours is left.
- No model name of an AI assistant in any file or commit message. Plain sentences in everything you write, comments included.

COMMIT: one, its message starting "FR-828 Part 0: " and ending with exactly these two trailer lines:
  (the co-author trailer line is in the working copy of this brief)
  Claude-Session: https://claude.ai/code/session_01JfZFTcXP1442Jh7BrkG3hS
At the end `git -C <worktree> status --short` is empty.

WRITE /home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R29-S4-pass2-report.md: each ruling, done / done differently (why) / not done (why), with file and lines; for L-1 the list of `closeSync` callers and the fifteen runs; for L-2 how "closed" is proven and every timing bound in milliseconds; the mutation table; the final runs with counts and log names; `git diff --stat 41b6968..HEAD`; every test line removed or changed; what you are unsure of.

WHO ASKED FOR THIS: the project's owner approved round 29 (this stage among them) and the full process for it on 8 December 2026. The coordinator (who wrote this brief) sends you, and checks your change himself afterwards.

YOUR FINAL MESSAGE (short, plain sentences, no file dumps): the head (or: not committed, and why); each ruling in one line; test counts; mutations NOT caught or caught only by a time-out; what you are unsure of; whether the worktree is clean and no process is left; the report's path.
