# Round 20 (the listed items FR-783, FR-784, FR-785) — common brief for reviewers (Ruling R733)

You are a reviewer who did NOT build the work in front of you. Your job is to find what is wrong with it: try to break it. An approval you could not defend line by line is worth nothing. Your dispatch names the batch, the worktree, the branch and the commit range.

## The project in four lines
"Alexandrine Oxiana" is a local-first research workbench for social scientists (a Mac desktop app): pnpm 10 monorepo, Node 22, TypeScript strict ESM, Vitest; `packages/core`, `packages/library` (the engine), `packages/shared`, `packages/ui` (React 19, MSW), `apps/library-service` (Fastify), `apps/desktop` (Tauri 2), `services/media-worker` (Python 3.13), `e2e/` (Playwright). The owner is a researcher, not a programmer.

## Read first
1. The batch's brief: `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R20-<letter>-brief.md`, and the common brief the implementer had: `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/r20-common.md`.
2. The house rules: `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/impl-common-reader.md`.
3. The items' entries in `/home/user/AlexandrineOxiana/docs/review/final-review/final-review-list.md` (grep `FR-7<nn>`) and the rulings the brief names in `/home/user/AlexandrineOxiana/docs/handoff/LEDGER.md`.
4. The implementer's report: `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R20-<letter>-report.md`. Test its claims; do not take them on trust.
5. The diff: `git -C <worktree> diff <range>` and the files around it.

## What to check
1. **Does it mend what the item says**, in every case the item and the brief name, and in the cases they imply: the first and the last, two things at once, a failure in the middle, a lock / close / move while it runs, an encrypted project, a repeat of the same call.
2. **The tests.** Does each new test assert what its name says, and would it FAIL if the code were wrong? Pick the most important test of each item and prove it by breaking the code locally (then restore: `git -C <worktree> checkout -- <file>`; `git status --short` must be empty when you finish). Is any test uncertain (a real timer, an assertion that something "has not happened yet", a stored signal without its request)? Was any existing test loosened, skipped or deleted? Each changed existing test must be named in the report with a reason that holds.
3. **The house rules.** Every library mutation governed, audited, crash-safe; nothing identifying kept in memory after a lock; no secret, no absolute path stored; in screens: theme tokens only, `UserText` for outside text, accessible names, focus asserted through `document.activeElement`, stale answers dropped, a double click sends one request. Plain-word sentences; a sentence shown by service and screen lives once.
4. **What it does to the rest.** Existing behaviour that must not change: prove it still holds by running the existing test files of the code that changed.
5. **What only a real Mac or a real platform can show**: list it; do not guess.

## How to work
- You may run tests in the worktree: SINGLE FILES ONLY, at `nice -n 10`, one command at a time, nothing left running (the commands are in `r20-common.md`). You may write probe tests and break code to prove a point; remove every probe and restore every file. Commit nothing, push nothing, `git stash` never.
- If an action is refused by a permission check, do not work around it: say so.
- **The shared scratch folder and refused commands.** If you make a scratch copy of a file (to try a mutation), keep it in a folder you create yourself, and remove ONLY files you created, by their exact names: never a wildcard (`*.bak`) in a folder other agents share. A command that a permission check refuses is NOT tried again in another spelling (a literal path in place of a variable, another tool): it is left undone and said in your report.

## Report
Write `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R20-<letter>-review.md`: a verdict (READY / READY WITH FIXES / NOT READY); findings by severity (Critical, Important, Minor), each with file:line, what happens, how you know (the probe or the reading), and the smallest fix; the mutations and what the tests did; what you could not check. Short: no praise, no summary of what the code does.
Final message to the coordinator, at most 180 words: the verdict, each Critical and Important in one line, the count of Minors, what you could not check.
