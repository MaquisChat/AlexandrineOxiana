# Phase 2, stage 1, Task 3 — the scheduled run. FULL process.

You build Task 3 of the plan `/home/user/AlexandrineOxiana/docs/superpowers/plans/2026-12-03-scheduled-profile-checks.md`. Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/p2-t3`, branch `p2s1-t3-run`, cut from the stage's join branch `p2s1-join` (commit 2d10735), which holds build 22 with round 23 (the tree of build 23) plus Task 1 (the timing core, `apps/library-service/src/due-core.ts`) and Task 2 (schedules inside the project, `packages/library/src/repo/schedules.ts`), both reviewed and mended. Work only in your worktree.

This is the unattended place: a capture that the rules refuse must stay refused with nobody watching, and a locked project must leave nothing behind in memory. A fresh reviewer will try to break what you build, with mutations. Every rule needs a test that fails without the line that keeps it.

## Read first, in this order
1. `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/p2-common.md` (it sends you to the working rules; all bind you). Two things in it are superseded for you: your base is `p2s1-join` as above, not `r23-join`; and the plan's Step 5 says "push": you do NOT push.
2. The plan: its head (Goal, Architecture, Global Constraints, Review Focus, What reuses what), **Task 3 in full, including the list "What Task 3 must do because the core does not"** (every line of it is a duty with its own test), the "Produces" blocks of Tasks 1 and 2, the "Interfaces" of Task 4 (it consumes what you produce), the sentences S7–S28 and S42 (you add no sentence; Task 4 shows them), and "Rulings by the coordinator".
3. The code you build on, as it is now (not as the plan guessed it): `apps/library-service/src/due-core.ts` with its head comment; `packages/library/src/repo/schedules.ts` with its head comment; `packages/shared/src/api/scheduled-checks.ts`; the Zotero scheduler `apps/library-service/src/zotero-sync-scheduler.ts` and how `state.ts` starts, stops and forgets it (your wiring stands beside each of those places).
4. In the binding ledger `/home/user/AlexandrineOxiana/docs/handoff/LEDGER.md`: `Ruling R827` and `Ruling R829` (grep them), and the numbers the plan's Task 3 names (R30, R42, R50, R116, R668, R669).

## What has changed since the plan's Task 3 was written (these override it where they differ)
- **Task 1's fix round.** `core.stop()` now returns even if `items()` or `obstacle` never settles, and a pass ended by a stop starts nothing and counts nothing. `dueAt` is a pure query. The core still keeps its marks across `stop()` and `start()`: make a NEW core for each opened library.
- **Task 2's fix round (Ruling R829).** (a) FAIL CLOSED: where a project's rules cannot be read, every change of a schedule is refused with `PolicyDeniedError`, the record of an attempt and of an outcome included. So: before a due check (and before "Check now") the holder reads the project's rules with the read a profile capture uses; if they cannot be read the check is HELD with the new hold `"rules-unreadable"` (it is in `CheckHold`), the door is NOT asked, nothing is recorded, and the audit log gains no entry. A `PolicyDeniedError` from recording an attempt or an outcome (the rules became unreadable during the run) is swallowed with one fixed debug note; the core's own count of the attempt stands. (b) The read of the schedules file is strict: a file with any unreadable or doubled entry throws "could not be read" as a whole. For such a project, and for `SchedulesNewerError`, NO item of that project is given to the core, the other projects' checks go on, and one fixed debug note is written per project until its file reads again (Task 4's route reads `listSchedules` itself and shows S34 or S35; the holder need not carry the difference). (c) A set clears a pause; a restored copy's schedules come back paused. (d) A schedule stores only a legal basis that was given; pass it on as the capture option, and where none is stored pass none (the capture takes the rules' default itself, as by hand).
- **R827 (6):** the sign-in wait stops only a run that has made no progress. If the run's journal cannot tell "waiting for the computer's permission" from "listing a long channel", build NO stop and report it under NEEDS A RULING.
- **R827 (7):** "Check now" while another download of the project runs is refused (409 `CHECK_HELD`, hold `busy`), not queued.

## What must hold (the reviewer's press points; say in your report where each is tested)
1. A scheduled check goes through exactly the door a capture by hand goes through (`startProfileRun`, the route's own steps moved, not copied): the rules are asked first and before every store; the project's acknowledgement for a browser sign-in is required; one run per project, one capture per platform (R116). Nothing else in the service may start a profile capture with `startedBy: "schedule"`.
2. The manual `capture-profile` route answers exactly as before: its existing tests unchanged and passing.
3. Held is not attempted: nothing written, nothing audited, tried again at the next tick. Refused and failed are attempts: recorded once, with the engine's own reason or the code, and asked again only at the next due time.
4. A lock: `forgetProject` leaves no key, address, handle, title or timer closure of that project in the holder or the core; no pass reads a locked project; a run cut by a lock or a close records nothing more. Unlock: `projectOpened` → `activate`, the overdue check runs two minutes later.
5. Nothing continues by itself after a quit (R668): after a restart an interrupted scheduled run waits for "Resume downloads", and the project's checks are held `run-waiting` meanwhile.
6. One scheduled check at a time in the whole library, whichever core started it.
7. `run`, `items()` and `obstacle` always settle (see the plan's list); `stopScheduler` returns promptly on close.
8. Debug notes are fixed text: no address, handle, project name or engine reason in a log line.

## Must not change
The Zotero scheduler and its tests; `due-core.ts` and `schedules.ts` (if one of them makes a duty impossible, stop and report under NEEDS A RULING: what you need, why, the smallest change); the names and signatures of the plan's "Produces" block for Task 3, which Task 4 is built against.

## Runs to report
The plan's Step 4 files, each as a single foreground run at `nice -n 10` with `NODE_OPTIONS="--use-openssl-ca"` and `--testTimeout 120000`; then `nice -n 10 pnpm -r typecheck`. `git status --short` empty at the end.

## Commit
`feat(service): scheduled profile checks through the Capture profile door (stage 1, T3)` (a second commit for the shared type or the `downloads.ts` change is fine). Each message ends with exactly:

```
Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01JfZFTcXP1442Jh7BrkG3hS
```

No model name anywhere else. Do not push.

## Report
`/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-P2S1-t3-report.md`: what you built with file:line; each test and that it failed first; where each of the eight press points and each line of the plan's duty list is tested; every departure from the plan and why; NEEDS A RULING items (what the plan says, what you found with file:line, the options, your recommendation); any sentence a person can read that is new (there should be none); the runs with counts. Final message: at most 150 words — the head commit, the counts, what is uncertain or needs a ruling.

## The machine is shared until about 11:55 UTC
A full verification of another branch is running on this machine (4 cores). Keep strictly to single test files at `nice -n 10`, one command at a time. First thing after `pnpm install --frozen-lockfile`: `nice -n 10 pnpm -r typecheck` once, and if the base is red stop and report it. Your test runs may be slow until then. A test of yours that fails only because the machine is busy is a test that depends on real time: say so in your report (which test, what it waits for) rather than lengthening a wait; where you can, drive time with the injected clock and fake timers as the Zotero scheduler's tests do.
