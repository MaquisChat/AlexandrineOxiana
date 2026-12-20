# Brief: FR-945 follow-up pins — tests only, no product change

Read `/home/user/briefs/COMMON.md` first; it binds. You are a FRESH TEST WRITER (you did not write this code). Ground:
the watched-folder engine must never read a file that is not on this computer (R251, R264, A6, R213). The repair is
approved; the third look found five places where a planted fault passes every test. Your job is to pin them. Do NOT
change product code (`watch.ts` and the like). If a pin seems impossible without a product change, stop and report.

**Worktree and branch:** `/home/user/wt/watch-blocks`, branch `wip/watch-transient-blocks`, at `b40e347f` (pushed).
Commit there (tests only); never push. Read first: `/home/user/briefs/watch-blocks-fixer2.md` (the last round's
rulings) and `git diff 476a3d91 b40e347f -- packages/library/src/import/`.

**TWO PHASES.** The full verification is running alone on this machine now.
- **Phase 1 (now): no `pnpm`, `vitest`, `node`, builds or any other program run.** Read, design and WRITE the new tests
  in `packages/library/src/import/watch.test.ts` (next to the existing FR-945 tests; reuse their helpers: darwin
  `dataless`, presence seams, the register lines). You may commit the untested tests as a work-in-progress commit only
  if you mark it `test(library): ... (FR-945, unrun)`; you will amend nothing later; add a second commit if a test needs
  fixing after it runs. Then end your turn with a two-line report; the coordinator resumes you with "phase 2".
- **Phase 2:** run the checks below one file at a time through `/home/user/bin/aotest`, at most one run at a time.

## The five gaps (reviewer 2's planted faults; the plant script is
`/tmp/claude-0/s/386105085435/scratchpad/wb-rev2-faults/plant3.py`, run it on a scratch copy and restore after each run)
- **J1 `gone-still-decides`:** `readOne`'s `if (why) return goUnreachable(why);` → `if (why) goUnreachable(why);`.
  When the folder is found gone while reading a name, nothing about that name may be decided until the folder is back
  (its record is kept, not dropped or re-judged). Pin: the folder goes away at the moment a counted not-downloaded name
  is read → that name's record and count are unchanged when the folder comes back, and the stop is shown once.
- **J3 `presence-only-nd-only`:** the presence-only branch must drop a sidecar's place on an "unknown" verdict too, not
  only on "not-downloaded".
- **J4 `press-nd-only`:** the same in the press (the user's "Download and import them").
- **J5 `registered-nd-only`:** the same in `registeredNotLocal`.
- **J6 `notfile-nd-only`:** an "unknown" record whose name is now a link or a folder is no longer counted (as for "nd").

For J3-J5 the existing "not-downloaded" sidecar tests show the shape; make an "unknown" variant of each (an "unknown"
verdict comes from the presence seam answering neither local nor not-downloaded; read how the code makes it). For J6
copy one existing "now a link / now a folder" test with an "unknown" first verdict.

## Checks (phase 2)
1. Each new test passes on `b40e347f`'s product code.
2. Each of J1, J3, J4, J5, J6 planted alone (plant3.py on the real file, restored with `git checkout -- <file>` after each
   run, `git status` clean afterwards) makes at least one new test fail. Quote the failure line.
3. `packages/library/src/import/watch.test.ts` whole, twice; `watch-local.test.ts`; `pnpm --filter @ao/library run
   typecheck`; `git diff --check b40e347f`.
Logs: `/tmp/claude-0/s/386105085435/scratchpad/wb-pins-<n>.log`.

## Report
Commits; each test and which plant it catches (quoted failure); checks with counts and logs; doubts. Short.
