# FR-821 and FR-824 — second look at a TEST-ONLY fix round. FULL process.

You are a FRESH reviewer. Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-821`, branch `fr-821-capture-temp`. The mends are the range `a7bc58a..f534651` (product code: `packages/library/src/capture/browser-capture.ts`, `packages/library/src/transcript-segments.ts`); an adversarial review found the product code correct and eight surviving mutations; the fix round is the ONE commit `f534651..0c8d831`, which may change only the two test files. You change nothing and commit nothing; a mutation of product code is applied alone and restored with `git -C <worktree> checkout -- <file>` before the next; `git status --short` is empty when you finish. Single test files in the FOREGROUND at `nice -n 10`, one command at a time; never `git stash`; never push; a command a permission check refuses is not tried again in another spelling or with another tool; remove only files you created, by exact name.

## Read
`/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-FR821-review.md` (findings M1 to M5 and the mutation table), `task-FR821-fix-brief.md` (the coordinator's rulings: M1, M2, M3 fixed in the tests; M4, M5 not built) and `task-FR821-fix-report.md`, all in that folder; then `git -C <worktree> diff f534651..0c8d831` in full.

## Check
1. The commit touches only `packages/library/src/capture/browser-capture-sealed.test.ts` and `packages/library/src/transcript-segments-sealed.test.ts`. No assertion that existed before was removed or weakened (go through every removed line of the diff and say what replaced it); the pinned hash that changed in the transcript test is the hash of the new pinned text as a PLAIN project stores it (derive it yourself).
2. Apply again, each alone, the review's surviving mutations A4, A10, B5 and B8 (as its table describes them): each is now KILLED (say how many tests fail). Apply A1, A9, B1, B2 and B12: say whether each still survives (they are ruled "not built"; a kill is fine, a survival is expected).
3. Three mutations of your own on each product file, chosen where you think the tests are still weakest, each alone: killed or survived, and for a survivor whether anything of an encrypted project could be exposed by it.
4. Each of the two test files run three times: steady? `NODE_OPTIONS="--use-openssl-ca" nice -n 10 pnpm --filter @ao/library exec vitest run <file> --testTimeout 120000`. Then `nice -n 10 pnpm --filter @ao/library typecheck`.

## Your second look
Write `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-FR821-second-look.md`: verdict (READY / NOT READY), the table of mutations, anything weakened, anything you would still want. Short, plain sentences. Final message: at most 100 words — the verdict, the kills, what survived and whether it matters.
