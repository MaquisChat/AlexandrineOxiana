# Phase 2, stage 1, Task 4 — the "Scheduled checks" list and "Check again" on the Capture screen. Lighter process.

You build Task 4 of the plan `/home/user/AlexandrineOxiana/docs/superpowers/plans/2026-12-03-scheduled-profile-checks.md`. Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/p2-t4`, branch `p2s1-t4-list`, cut from the stage's join branch `p2s1-join` (commit d6f71dc), which holds build 25 plus Task 1 (the timing core, `apps/library-service/src/due-core.ts`), Task 2 (schedules inside the project, `packages/library/src/repo/schedules.ts`) and Task 3 (the scheduled run, `apps/library-service/src/profile-checks.ts`), all reviewed and mended. Work only in your worktree. Start with `pnpm install --frozen-lockfile` there (if the worktree does not exist: `git -C /home/user/AlexandrineOxiana worktree add /home/user/AlexandrineOxiana/.claude/worktrees/p2-t4 -b p2s1-t4-list p2s1-join`; check `git log --oneline -1` shows d6f71dc).

What the feature is: a researcher captures a YouTube channel, an Instagram or a TikTok profile on the Capture screen. Stage 1 lets the app capture such a profile again by itself every day or every week while it is open. Tasks 1 to 3 built the timing, the stored schedules and the unattended run. No screen shows any of it yet. You build the routes and the screen: the "Check again" choice in the "Capture profile" form, the "Scheduled checks" list below the capture queue, "Add a profile", and the queue's line for a run started by a check.

The coordinator reads your diff and runs your tests (the lighter process: no separate adversarial reviewer), so say plainly in your report where each point below is tested.

## Read first, in this order
1. `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/p2-common.md` (it sends you to the working rules `r21-common.md`, `r22-common.md`, `r23-common.md`; all bind you). Two things in it are superseded for you: your base is `p2s1-join` d6f71dc as above, not `r23-join`; and the plan's Step 5 says "push": you do NOT push.
2. The plan: its head (Goal, Architecture, Global Constraints, Review Focus, What reuses what); **Task 4 in full**; the "Produces" blocks of Tasks 2 and 3 (what you consume); the Files and Interfaces of Tasks 5 and 6 (they build on yours); **"New sentences" in full**; **"Open points" in full** (the coordinator's rulings).
3. The code you build on, as it is NOW (not as the plan guessed it): `packages/shared/src/api/scheduled-checks.ts`; the head comment of `packages/library/src/repo/schedules.ts`; `apps/library-service/src/profile-checks.ts` (the holder: what it gives for a schedule's next due time, its hold, whether it runs, and "Check now"); one existing route file of the desktop app that refuses a locked project and an extension token (find the model the plan's "What reuses what" names, else the Zotero settings routes); `packages/ui/src/screens/Capture.tsx`, `packages/ui/src/components/CaptureQueue.tsx`, the stand-ins `packages/ui/src/test/captureService.ts`.
4. In the binding ledger `/home/user/AlexandrineOxiana/docs/handoff/LEDGER.md`, grep and read: `Ruling R827`, `Ruling R829`, `Ruling R834`, `Ruling R837`, `Ruling R846`.

## What has changed since the plan's Task 4 was written (these override it where they differ)
- **S19 is not built** (Ruling R834: the app cannot tell a permission prompt from a long listing). Leave S19 out of `SCHEDULED_CHECK_TEXT`: no text without a place that shows it. A failed check shows S17 with its reason.
- **S24, S25, S26 and S42 are today written word for word in the service** (the 409 `CHECK_HELD` answer to "Check now", Ruling R834 point 4). Move them into the shared texts and make the service import them: one place for each sentence. The answers must read exactly as before (the existing service tests pass; where a test retyped a sentence, it may import it instead: say which).
- **The hold `rules-unreadable`** (Ruling R829) exists in `CheckHold`: the list shows S42 for it, as it shows S24, S25, S26 for the other holds.
- **`nextDueAt(schedule, projectId)`**: the project is required (Ruling R837).
- **A completed check before Task 5:** the "what changed" line (S38 to S41, `checkChangeLine`) is Task 5. Until then a completed check shows its date alone in "Last check". Task 5 follows at once on this branch; nothing goes to a person in between. Do not invent an interim wording.
- **Build 25 is in your base** (a lock ends a project's jobs; a destruction ends the jobs on its files). You change none of that. Your routes answer 423 for a locked project before anything of the project is read.
- **The wording.** The owner has read and approved S1 to S28 as drafted (Ruling R901). S29 to S42 are built as drafted too; the owner may still change them. So: EVERY text a person reads lives in the one constant `SCHEDULED_CHECK_TEXT` (or the functions beside it for the texts with a date, a number or a reason), word for word as in the plan's "New sentences"; the screen, the routes and every test import it and never retype a sentence. A later change of wording must be an edit in that one file.

## What must hold (say in your report where each is tested)
1. **The routes are the desktop app's only.** An extension token reaches none of them. A locked project answers 423 before anything is read: no title, no address, no count of a locked project's schedules leaves the service.
2. **Setting a schedule asks the rules first** (`checkCaptureAllowed`, then `setSchedule`). A refused one answers 403 with the engine's own reason and writes nothing (no schedule, no audit entry beyond what the engine itself writes for a refusal today: say what you found).
3. **Every change goes through Task 2's governed functions.** The routes add no write of their own to the schedules file.
4. **Text from outside is shown as text.** Profile titles, addresses and reasons go through `UserText`; no `innerHTML` anywhere; colours come from theme tokens only (run the repository's own CSS check and colour check: find their scripts in the root `package.json` and name the commands in your report).
5. **The capture by hand is unchanged.** With "Check again" left at "Never", `capture-profile` is sent exactly as before and nothing else is sent. The existing tests of `Capture.test.tsx` and of the capture routes pass unedited; if one must be edited because the form has a new field, say which line and why.
6. **"Check again" set:** after `capture-profile` has answered, the screen posts the schedule with the same options minus `until` and `maxItems`, the same legal basis and the estimate's title; S5 on success, S6 with the reason when the capture started but the schedule could not be set. A schedule is never posted when the capture itself was refused.
7. **Dates** are formatted as the plan says (`Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone })`, the year added when it is not the current year, the project's zone from the response, else the computer's); never the word "UTC".
8. **A person using a keyboard or a screen reader can use the list:** it is a real table with column headers; each row's buttons say which profile they act on in their accessible name (follow how `CaptureQueue` names its buttons); a message after an action (S11, S13, S14) is announced as the existing screens announce theirs.
9. **Nothing new at rest.** No new file, no new stored field: the list is read from the schedules file and the holder each time.

## If something cannot be built as written
Do not work around it: write NEEDS A RULING in your report (what the plan or this brief says, what you found with file:line, the options, your recommendation) and build the rest.

## Runs to report
Each alone, in the foreground, at `nice -n 10`, with `NODE_OPTIONS="--use-openssl-ca"`, the package's OWN test time-outs (never `--testTimeout`), each run under ten minutes: the plan's Step 2 and Step 4 commands for your new test files; then the existing files `apps/library-service/src/profile-checks-service.test.ts`, `src/profile-checks.test.ts`, `src/due-core.test.ts`, the capture routes' test file(s) you touched or stand beside, `packages/library/src/repo/schedules.test.ts`, `packages/ui/src/screens/Capture.test.tsx`, the tests of `CaptureQueue`; `pnpm --filter <package> typecheck` for `@ao/shared`, `@ao/library`, `@ao/library-service`, `@ao/ui`; the CSS check, the colour check and the build of the screens (root scripts). Name each test file's counts and its slowest test. Another agent or two are running tests on this 4-core machine: a test that fails once is run again alone before you conclude anything, and you say so. The machine may restart: commit as soon as a part is green and write your report early. `git status --short` empty at the end.

## Commit
`feat: the Scheduled checks list and Check again on the Capture screen (stage 1, T4)` (a few commits are fine). Each message ends with exactly:

```
Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01JfZFTcXP1442Jh7BrkG3hS
```

No model name anywhere else. Do not push.

## Report
`/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-P2S1-t4-report.md`: what you built with file:line; each test and that it failed first; where each of the nine points above is tested; every place you departed from the plan and why; NEEDS A RULING items; every sentence a person can read, word for word, with its S number (there must be none without a number); the runs with their counts. Final message: at most 150 words: the head commit, the counts, what is uncertain or needs a ruling.
