# Phase 2, stage 1, Task 1 — review brief (the timing core)

You are a FRESH reviewer: you did not build this. Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/p2-t1`, branch `p2s1-t1-due-core`, range `755451f..4278dcb` (one commit; two new files: `apps/library-service/src/due-core.ts`, 305 lines, and `due-core.test.ts`, 469 lines).

## Read first, in this order
1. `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/r23-review-common.md` (it sends you to older common briefs: read them; the working rules in them bind you — tests in the foreground only, single files at `nice -n 10`, one command at a time; never `git stash`; never push; never commit; remove only files you created, by exact name; a refused command is not tried again in another spelling or with another tool).
2. The plan `/home/user/AlexandrineOxiana/docs/superpowers/plans/2026-12-03-scheduled-profile-checks.md`: its head (Global Constraints, Review Focus), **Task 1** in full, Task 3's "Interfaces" and "Decisions" (Task 3 is the core's only user: it feeds `items`, `obstacle` and `run`), and "Open points" (the coordinator's rulings).
3. The implementer's brief `task-P2S1-t1-brief.md` and report `task-P2S1-t1-report.md` in the PLAN folder.
4. `due-core.ts` in full, then its tests. For comparison only: `apps/library-service/src/zotero-sync-scheduler.ts` (the patterns were copied from it; it is unchanged and is not under review).

## What this code is
A clock-driven core that decides WHEN an item is due and runs one item at a time. Its first user will start unattended captures of social-media profiles for a researcher (daily or weekly), so its failures are: a capture started more often than asked, several at once, a capture started the moment the app opens, a check that silently never runs again, and something of a locked (encrypted) project left in memory.

## This task is on the LIGHTER process (the owner's instruction, Ruling R825)
You are its ONE review. Sort every finding: **Critical** or **Important** (it will be fixed), **Rare situation** (real, but needs an unusual sequence: it is listed, not built), **Minor** (listed, not built). Be strict about the line: Important means a person using scheduled checks in an ordinary way, including a Mac that sleeps every night, a clock change, a lock or an unlock, would meet it.

## Press on (prove or refute each; a finding needs a test or a command that shows it)
1. **More than one run, or too many.** A sleep of days (the wall clock jumps, the steady clock does not, and the reverse); a wall clock set back and forward; `items()` still showing the old `lastAttemptAt` after a run; a `run` that throws; `noteAttempt`; stop then start; two passes overlapping (can `arm` ever create two timers, or a pass start while another is in flight?).
2. **Never again.** Can the timer fail to be re-armed (an exception path, a `stop` during a pass followed by `start`, a `run` that never settles, `items()` that never settles)? Which of these are the core's to solve, and which are its caller's? Say so plainly.
3. **The first two minutes** after `start` and after `activate(group)`, with everything overdue; also an item whose dates cannot be read (`countFrom` not a date, no `lastAttemptAt`): when does it run, and is "at once" a safe answer for an unattended capture?
4. **Held is not an attempt**: an obstacle, `run` answering `{attempted:false}`, an obstacle that throws: nothing counted, tried again at the next tick, and no busy loop within a pass.
5. **Memory after `forget(group)`**: every map; a `forget` that arrives while `items()`, `obstacle` or `run` of that group is in flight; and `dueAt(item)` (a public query) called for an item of a forgotten group afterwards: `parts()` writes to `future` — can a query put a forgotten group's key back? Also: what stays in memory after `stop()`, and should the caller make a new core for each opened library? (Report it for Task 3; do not treat the Zotero scheduler's same habit as a finding here unless a locked project's key can remain.)
6. **The tests.** For each of the fifteen named tests: break the product line it guards and see it red (restore each mutation with `git -C <worktree> checkout -- apps/library-service/src/due-core.ts`; leave the worktree clean). Name every rule in the file's head comment that no test would catch if broken. Are the fake-timer tests honest about the two clocks (do they move `Date` and `performance` separately where the rule is about their difference)?
7. **The interface**: is it exactly the plan's "Produces" block (names, parameters, constants: `CHECK_FIRST_RUN_MS` 120_000, `CHECK_TICK_MS` 60_000, `CHECK_STEADY_FLOOR_MS` 3_600_000)? The implementer's three open choices (an `obstacle` that throws counts as held; a `run` that throws counts as an attempt; `dueAt` on a stopped core is Infinity): is each the safe one?

## Runs (foreground, one at a time)
`NODE_OPTIONS="--use-openssl-ca" nice -n 10 pnpm --filter @ao/library-service exec vitest run src/due-core.test.ts --testTimeout 120000`, the same for `src/zotero-sync-scheduler.test.ts`, and `nice -n 10 pnpm --filter @ao/library-service typecheck`.

## Report
`/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-P2S1-t1-review.md`: a verdict (READY / READY WITH FIXES / NOT READY); findings sorted as above, each with file:line, what happens, and the test or command that shows it; the mutation table; what Task 3 must do because the core does not; what you could not check. `git status --short` in the worktree must be empty when you finish. Final message: at most 200 words.
