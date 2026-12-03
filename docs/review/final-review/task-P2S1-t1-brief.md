# Phase 2, stage 1, Task 1 — the timing core

You are a FRESH implementer. Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/p2-t1`, branch `p2s1-t1-due-core`, head 755451f. Work only there. Your task letter is `t1` (report: `task-P2S1-t1-report.md`).

## Read first
1. `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/p2-common.md` (it sends you to the working rules; all bind you).
2. The plan, as the common brief says; your task is **"Task 1: The timing core"**.
3. The code you take your patterns from (read, do not change): `apps/library-service/src/zotero-sync-scheduler.ts` and its test `zotero-sync-scheduler.test.ts` (the one re-armed timer, the two clocks, `Mark`, `after`, the future pin, `idle()`, the fake-timer harness).

## What to build
Exactly Task 1: `apps/library-service/src/due-core.ts` and `due-core.test.ts`, with the interface in the plan's "Produces" block and the fifteen named tests. The core decides WHEN something is due and runs one thing at a time; it knows nothing about profiles, projects or captures, writes no file and starts nothing by itself outside `run`. `CHECK_FIRST_RUN_MS` is 120_000 (2 minutes; Ruling R827).

## Must not change
- The Zotero scheduler and its tests: not one line. You copy its patterns into a new file; you do not share code with it in this task.
- Any other file. This task adds two files.

## What a reviewer will press on
A sleep of days giving more than one run; a wall clock that leaps; a timer left behind after `stop()`; a run started in the first two minutes; a held item counted as an attempt; anything of a forgotten group left in memory; a pass that overlaps another.

## Runs to report
`nice -n 10 pnpm --filter @ao/library-service exec vitest run src/due-core.test.ts --testTimeout 120000`, the Zotero scheduler's test file (unchanged, still passing), `nice -n 10 pnpm --filter @ao/library-service typecheck`.

Process weight: lighter (R825). One commit: `feat(service): a timing core for things that fall due (stage 1, T1)`.
