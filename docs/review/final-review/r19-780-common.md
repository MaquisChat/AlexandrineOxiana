# "A source that stops answering" (FR-780) — common brief for implementers (Ruling R715)

You are the implementer of ONE task (T1 … T5) of an implementation plan, in your own git worktree, on your own branch. Your dispatch names your task, your worktree, your branch and its base.

## The project in four lines
"Alexandrine Oxiana" is a local-first research workbench for social scientists (a Mac desktop app): pnpm 10 monorepo, Node 22, TypeScript strict ESM, Vitest; `packages/library` is the engine (governed, audited changes made crash-safe by a transaction marker; projects can be encrypted and LOCKED), `apps/library-service` (Fastify) serves it, `apps/desktop` (Tauri 2) is the shell. The owner is a researcher, not a programmer: every sentence on a screen is plain words, and the words fixed in the plan are fixed.

## Read first, in this order
1. The plan: `/home/user/AlexandrineOxiana/docs/superpowers/plans/2026-12-01-a-source-that-stops-answering.md` — sections 1 and 2 (the design) IN FULL, then the head of section 3, then YOUR task in full, then section 4 (Review Focus) and section 6 (the coordinator's rulings — they bind you and some ADD to a task). Read the "Produces" / "Consumes" of the tasks yours consumes from or produces for; do not build them.
2. The house rules: `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/impl-common-reader.md`, in full.
3. The rulings the plan names (`grep -n -E "Ruling R(26|247|379|386|546|707|709|715)\b" /home/user/AlexandrineOxiana/docs/handoff/LEDGER.md | cut -c1-3500`).
The plan is NOT in your worktree (it lives on the documents branch): read it at the path above and do not copy it in.

## How to work
- Follow your task's steps in order. **Tests first:** write the tests the task names (same names, the assertions it pins), SEE THEM FAIL for the right reason, then implement. Names, signatures, values and sentences in the plan are exact: other tasks are built against them. If you believe one is wrong or cannot be built as written, do NOT silently change it: build as far as is safe and put it under "NEEDS A RULING" in your report (what the plan says, what you found with file:line, the options, your recommendation).
- The plan was written from reading the code at commit 605215c; a line number or a helper's name in it may be slightly off, and your base may be later. Find the real thing by reading. That is not a ruling matter; say what you found in one line.
- This is the store's core. A read stuck in the operating system cannot be cancelled: never write code or a test that assumes it can. Never loosen, skip or delete an existing test; `key-lock-race.test.ts`, `close-during-attach.test.ts`, `txn-completion.test.ts` and the lock tests must pass UNCHANGED unless the plan names a change. A test that asserted behaviour your task changes is changed and NAMED in your report.
- No real stalled mount and no real timer in a product wait: the plan's seam (`sourceTest.before`, `sourceTest.clock`), a FIFO where the plan says so. Every held promise is released in a `finally` AND by `onTestFinished`, and let go before any `afterEach` closes a thing that waits on it (the shape that hung a whole run in round 18: R706).
- Work ONLY in your worktree. NEVER `git stash`. Do not push. Do not edit anything under `docs/`. Add no dependency.
- Commit as your task's last step says, staged by path, the message ending with exactly the two trailer lines your dispatch gives you. No model name anywhere else.
- Verify with SINGLE TEST FILES ONLY, each at `nice -n 10`, one command at a time, nothing left running (the machine has 4 cores and is shared): `NODE_OPTIONS="--use-openssl-ca" nice -n 10 pnpm --filter <package> exec vitest run <path> --testTimeout 120000`; typecheck of a package you touched: `nice -n 10 pnpm --filter <package> typecheck`. A time-limit failure is re-run alone before you believe it. `git status --short` is empty at the end.
- If an action is refused by a permission check, do not work around it: say so in your report.

## Report
Write `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R19-T<your task number>-report.md`: what you built, per step, with file:line; each test and that it failed first; every researcher-visible sentence that is new or changed, word for word (or "none"); existing tests you changed, each named with why; **NEEDS A RULING** (may be empty); anything in the code the plan did not expect; the runs (the last summary line of each).
Final message to the coordinator, at most 150 words: status (DONE / DONE_WITH_CONCERNS / BLOCKED), head commit, tests added, what needs a ruling, the runs in one line. Exactly one final message.
