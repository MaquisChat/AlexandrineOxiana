# Round 23, batch T — tests that can fail for no fault, and what the shifted-clock sweep found (FR-806, FR-811, the remainder of FR-710; Ruling R814)

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/kg-3b`, branch `r23-t-tests` (from 4fd348d). You are the implementer. **You change TESTS only, plus one comment in `scripts/clock-shift.mjs`. No product code.**

## Read first, in this order
1. `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/r23-common.md` (it sends you to two older common briefs: read all three; they bind you).
2. The entries FR-806 and FR-811 in `/home/user/AlexandrineOxiana/docs/review/final-review/final-review-list.md` (`grep -n "^- \*\*FR-806\b\|^- \*\*FR-811\b"`).
3. `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R22-k-report.md` in full: what the clock shift is (`scripts/clock-shift.mjs`, `AO_CLOCK_AT`, `NODE_OPTIONS --import`), how a test was pinned, how a product fault was kept as an `it.fails` test, and the command at its end.
4. How FR-801's test was mended in round 22: `git log --oneline --grep="FR-801" 4fd348d` and that commit's diff of `packages/library/src/import/watch.test.ts`.

## Part A — FR-806
`packages/library/src/import/watch.test.ts`, "a file written in 3 chunks is imported once…" (about :340): it runs on real timers with a 30 s limit and failed once on a cold, loaded run. Mend it as FR-801's test was: the wait goes through the injected clock, or the true resting state is awaited. The test must still be able to fail: break the product line it guards and see it red.

## Part B — FR-811
- `packages/library/src/find/search.test.ts` about :525 ("each service receives exactly the typed words…"): the two services' requests can arrive in either order.
- `apps/library-service/src/search-settings-routes.test.ts` about :935 ("a save that still switches every copy service off…"): failed once in a whole pass, passes alone.
For each: FIND THE CAUSE FIRST and prove it (force the other order, or the timing, and see the test fail the same way). Then mend the test. If the cause is in the product (a real race a person could meet), do NOT mend: keep it as a test marked `it.fails` that shows it, and put it under NEEDS A RULING.

## Part C — what the sweep found
The coordinator ran the engine's whole suite (`packages/library`, 206 files) and the command line's (`apps/cli`) on commit 4fd348d under shifted clocks. Results: `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/clock-sweep.log`; the full output of each pass: `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/clock-sweep-lib-C.out` (2026-12-04T02:00:00Z, America/Chicago), `…-lib-A.out` (2026-12-02T23:59:57Z, UTC), `…-lib-D.out` (2026-12-03T19:00:00Z, Pacific/Auckland), `…-lib-B.out` (2026-12-31T23:59:57Z, UTC), `…-cli-E.out` (2027-01-31T12:00:00Z, UTC), `…-cli-F.out` (2027-03-14T07:59:57Z, America/Chicago). Read them with `grep -n "FAIL\|AssertionError\|expected" <file>`; do not print whole files.

Red in every engine pass (the same tests each time):
- `src/fs/file-lock.test.ts`: "two holders never overlap…", "two waiters that both see the same stale lock…", "R306 c: two waiters that both see the same FUTURE-dated stale lock…".
- `src/import/zotero-sync-settings.processes.test.ts`: "a change to the settings beside an appended history record…", "a lock that stays taken: the change fails after 5 seconds…", "damaged content found by a read is set aside under the lock too…", and in three passes "the review's probe: two changes for two libraries…".
- `src/export/project-export.test.ts`: "I1: the export is written to <folder>.partial…stale .partial folders are removed", "R94 after FR-638: a crashed export an earlier build left…".
Red in pass B only (the year's last seconds): `src/lists/run-journal.test.ts`, "a run finished with failures that an older build claimed is kept whatever the caps, with its items (R676)".
Red in both command-line passes: `src/commands/zotero.test.ts`, "R306 b: when the settings' damaged content cannot be set aside because another program holds their lock…".

The coordinator's reading, NOT yet proved: the shift moves `Date` but cannot move the file system's clock, so wherever the product compares a FILE's time (`stat`'s mtime) with `Date.now()`, a lock looks stale or a leftover looks old. For EACH red test, establish with evidence which it is:
- **(i) an artifact of the shift**: run the file alone under the same instant and under the real clock; open the product code and show the line that compares a file's time with the clock. Then: say the limit in the head of `scripts/clock-shift.mjs` (a short paragraph: what the shift cannot reach, and which test files therefore cannot be run under it) — that comment is the one non-test change you may make. Do not change such a test, unless an injected clock that already exists lets it stand on its own with no product change.
- **(ii) the test's own fault at that instant** (a boundary of the day, the month or the year): pin it as round 22's batch K pinned its three.
- **(iii) a product fault**: do NOT mend. Keep it as a test marked `it.fails` and put it under NEEDS A RULING with what a person would see.
The run-journal test of pass B gets its own look: is it the year's end, or load?

## Part D — a question to answer by reading (no change)
A library can be kept on a network share, where a file's time may be set by the file server's clock. How do `packages/library/src/fs/file-lock.ts` (`withFileLock`) and the library's own lock file (its heartbeat; start from `packages/library/src/reconnect.ts` and wherever the lock is taken and judged stale) decide that a lock is stale: by the FILE's time against this computer's clock, or by a time written INSIDE the file by the holder? For each lock, a table: what is compared with what; what happens when the file server's clock is AHEAD of this computer's by more than the stale limit, and when it is BEHIND; which existing test covers it (R306 c's "FUTURE-dated" tests). If a person could lose data or have two holders at once because of such a difference, put it under NEEDS A RULING with the smallest mend you see. Change nothing.

## What must not change
Product code; any Vitest configuration; `.github/`. No test is loosened, skipped or deleted (an `it.fails` for a proved product fault is the one exception, and it goes under NEEDS A RULING).

## Runs (foreground, one at a time, `nice -n 10`)
Each test file you changed: five times alone under the real clock; once under 2026-12-31T23:59:57Z `TZ=UTC` and once under 2026-12-04T02:00:00Z `TZ=America/Chicago` (unless Part C shows the file cannot run under a shift: then say so). `node --test scripts/clock-shift.test.mjs`. The typecheck of each package whose tests you changed.

## Report and final message
Write `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R23-t-report.md`: Part A and B — the cause proved, the mend, the mutation that still turns it red; Part C — one row per red test: class, the evidence (the product line, the two runs), what you did; Part D — the table; NEEDS A RULING; the runs with counts. Commit on `r23-t-tests` with the trailers from your dispatch; do not push. Final message: at most 180 words.
