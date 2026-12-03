# Phase 2, stage 2, Task 2 — three test gaps the second look found (tests only). FULL process.

You are a FRESH fixer. Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/p2s2-t2`, branch `p2s2-t2-page-text`, head 8e3b694. Work only there. A second look at this branch (a saved web page's readable text, made after the capture's answer in a worker thread, ended at a lock, a close or a time-out) found the product code right and three places where a test does not hold the rule it should. You change TEST files only (and the test helper `packages/library/src/capture/page-text-testing.ts` if a seam needs it). If you find that a rule cannot be tested without changing product code, STOP on that point and report it under NEEDS A RULING: do not change product code.

## Read first
1. `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/p2s2-common.md` and the working rules it sends you to: all bind you (single test files in the FOREGROUND at `nice -n 10`, one command at a time, each run under ten minutes; no background processes; never `git stash`; never push; do not edit anything under `docs/`; remove only files you created, by exact name, never a wildcard; a refused command is not tried again in another spelling or with another tool; no model name anywhere but the two commit trailers).
2. The second look `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-P2S2-t2-second-look.md` IN FULL (findings F2, F3, F4; its mutation table: X1, X3, X4 and the other survivors; its probes P11 and P12), then `task-P2S2-t2-fix-report.md` in the same folder (how the held seam worker and `pageTextIdle` are used).
3. The code: `packages/library/src/capture/page-text.ts` whole, `page-text-testing.ts`, and the test files `capture/page-text.test.ts`, `capture/browser-capture-text.test.ts`.

## The coordinator's rulings (Ruling R859): build these
1. **(F2) The test "twenty captures at once" must show the TEXT queue's limit, or stop claiming it.** Today the page cleaner's own limit (2 at once, 8 waiting) drops ten of the twenty pages before the text queue sees them. Make the test reach the text queue's limit itself (for example with the cleaner's limits widened for this test through its existing tuning seam, or by counting on the text queue alone), so that the second look's mutation X4 (the text queue's waiting limit removed) FAILS this test; its other assertions stay (every answer comes at once; no text work on the main thread).
2. **(F3) After `disposePageText` a later capture gets its text.** One test at the engine level: a capture gets its text; `disposePageText(repo)`; another capture into the same open library gets its text too (`pageTextIdle`, then exactly one `page-text`). The second look's mutation X1 (`jobsOf.delete(lib)` removed in `disposePageText`) must FAIL it.
3. **(F4) A stop that lands between a job's turn and its worker's start still ends the job at once.** `page-text.ts` about :150, the guard `if (signal.aborted) return reject(new Stopped())` at the top of `inWorker`. A test that aborts the job's signal exactly in that gap (find the smallest way with the existing seams: for example a seam worker script whose resolution is delayed, or two jobs where the second's stop is aborted while it waits for its turn and the first is then released) and proves that no worker of the stopped job ever starts (no beat of its tag) and that the job ends without waiting for the 15 s budget. The second look's mutation X3 (the guard removed) must FAIL it. If the existing seams cannot reach the gap, say exactly why and what the smallest product seam would be: do not add it.
4. **The other survivors of the second look's table:** for each of the six that survived, one line in your report: killed now by your tests, or why it makes no difference in practice (the second look says four do not).
5. No product code changes; no new dependency; no test that existed is weakened (list every changed line of an existing test and what replaced it).

## Proof
For each of the three tests: apply the named mutation alone, see the test FAIL, restore with `git checkout -- <file>`. Then three runs of each changed test file: steady on this busy machine? `NODE_OPTIONS="--use-openssl-ca" nice -n 10 pnpm --filter @ao/library exec vitest run <file> --testTimeout 120000`; `nice -n 10 pnpm --filter @ao/library typecheck`. `git status --short` empty at the end.

## Commit
`test(library): the text queue's limit, a capture after a disposal, and a stop before the worker starts (stage 2, T2 second look)`, ending with exactly:

```
Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01JfZFTcXP1442Jh7BrkG3hS
```

No model name anywhere else. Do not push.

## Report
`/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-P2S2-t2-tests-report.md`: per ruling, the test (file:line), the mutation and how many tests failed with it; the line on each other survivor; every changed line of an existing test; the runs with counts; NEEDS A RULING items. Final message: at most 100 words — the head commit, the three kills, anything you could not do.
