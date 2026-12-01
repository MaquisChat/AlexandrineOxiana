# Round 21 (the remaining listed items: the census of round 20 and FR-786 to FR-794) — common brief for implementers (Ruling R757)

You are the implementer of ONE batch of a round of small listed items, in your own git worktree, on your own branch. Other agents build other batches at the same time in theirs. Your dispatch names your batch, your worktree, your branch and your own brief.

## The project in four lines
"Alexandrine Oxiana" is a local-first research workbench for social scientists (a Mac desktop app): pnpm 10 monorepo, Node 22, TypeScript strict ESM, Vitest; `packages/core`, `packages/library` (the engine), `packages/shared`, `packages/ui` (React 19, MSW), `apps/library-service` (Fastify), `apps/desktop` (Tauri 2), `services/media-worker` (Python 3.13), `e2e/` (Playwright, Chromium and WebKit). The owner is a researcher, not a programmer: every sentence on a screen is plain words.

## Read first, in this order
1. Your own brief (the path is in your dispatch), in full.
2. The house rules: `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/impl-common-reader.md`, in full.
3. The item's own entry in the list, for its history: `/home/user/AlexandrineOxiana/docs/review/final-review/final-review-list.md` (grep `FR-<number>`), and the rulings your brief names in `/home/user/AlexandrineOxiana/docs/handoff/LEDGER.md` (grep `Ruling R<n>`). These files are NOT in your worktree (they live on the documents branch): read them at these paths and do not copy them in.

## How to work
- Your base is build request 20 (commit 7a7125e). Start with `pnpm install --frozen-lockfile` in your worktree if `node_modules` is not current.
- **Tests first:** write the test, SEE IT FAIL for the right reason, then mend. For a "to be CHECKED" item: first prove with a test whether the fault exists. If it does not, keep the test (it now guards the behaviour), change no product code, and say so.
- **A rough edge is a small fix.** For each item, in this order: (1) does it still hold? Later rounds may have closed it: prove it with a test that fails; if it no longer holds, keep the test as a guard, change no product code and say so. (2) The smallest change that mends it, one commit per item. (3) An item that turns out to need a decision about what the researcher sees, or is plainly larger than its entry, is NOT guessed: build what is safe and put the rest under NEEDS A RULING with the options and your recommendation.
- Keep each mend to what the item needs. No refactoring beside it, no new dependency, no new sentence where an existing one says it. A new or changed sentence that a researcher sees is reported word for word.
- Names, JSON shapes and sentences that other code or other tests read are not changed silently. If you believe your brief is wrong or cannot be built as written, do NOT silently change it: build as far as is safe and put it under "NEEDS A RULING" in your report (what the brief says, what you found with file:line, the options, your recommendation).
- Never loosen, skip or delete an existing test. A test that asserted behaviour your item changes is changed and NAMED in your report.
- A test that waits waits for the true resting state and asserts it exactly: no sleep, no retry. Every wait in code under test goes through an injected sleep or a fake clock. Where a test asserts that a request was cancelled, keep the mock's `request` object and read `request.signal.aborted` when asserting. A promise a test holds back is released when the test ends (`onTestFinished`).
- Work ONLY in your worktree. NEVER `git stash`. Do not push. Do not edit anything under `docs/`.
- Commits: one per item, staged by path, each message ending with exactly the two trailer lines your dispatch gives you. No model name anywhere else.
- Verify with SINGLE TEST FILES ONLY, each at `nice -n 10`, one command at a time, nothing left running (the machine has 4 cores and is shared by several agents; whole-suite runs under load only produce false failures, and the coordinator runs one full verification after the join):
  - TypeScript: `NODE_OPTIONS="--use-openssl-ca" nice -n 10 pnpm --filter <package> exec vitest run <path> --testTimeout 120000` (packages: `@ao/ui`, `@ao/library`, `@ao/shared`, `@ao/core`, `@ao/library-service`, `@ao/cli`).
  - Typecheck of a package you touched: `nice -n 10 pnpm --filter <package> typecheck`.
  - Interface CSS, if you touched CSS: `pnpm --filter @ao/ui run lint:css` and `pnpm --filter @ao/ui run lint:colours`.
  - Python: `cd services/media-worker && nice -n 10 .venv/bin/python -m pytest tests/<file> -q` (create the venv as the package's README says if it is missing).
  - A browser scenario file, ONLY if your brief says so: `nice -n 10 pnpm e2e -- --app-only <e2e/file.spec.ts> --trace off`.
  A time-limit failure is re-run alone before you believe it. `git status --short` is empty at the end.
- If an action is refused by a permission check, do not work around it: say so in your report.
- **The shared scratch folder and refused commands.** If you make a scratch copy of a file (to try a mutation), keep it in a folder you create yourself, and remove ONLY files you created, by their exact names: never a wildcard (`*.bak`) in a folder other agents share. A command that a permission check refuses is NOT tried again in another spelling (a literal path in place of a variable, another tool): it is left undone and said in your report.

## Tests
Each beside the existing tests of the code it changes; each seen failing first. Run every test file that IMPORTS what you changed (find them by search), not only the files beside your change. A claim that an item "no longer holds" is proved on EVERY path the entry names, not on one.

## Report
Write `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R21-<your batch letter>-report.md`:
- per item: what you found, what you built, with file:line; each test and that it failed first (or, for a checked item, what the test proved);
- every researcher-visible sentence that is new or changed, word for word;
- existing tests you changed, each named with why;
- **NEEDS A RULING** (may be empty);
- anything you found in the code that the brief did not expect;
- the runs (the last summary line of each).
Final message to the coordinator, at most 150 words: status (DONE / DONE_WITH_CONCERNS / BLOCKED), head commit, tests added, what needs a ruling, the runs in one line. Exactly one final message.
