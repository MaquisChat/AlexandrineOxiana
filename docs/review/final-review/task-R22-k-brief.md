# Round 22, batch K — the test suite under a shifted clock (FR-710; Ruling R796)

You are the implementer. Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/kg-3a`, branch `r22-k-clock`, base build request 21 (e793996). Read `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/r22-common.md` first (it sends you to `r21-common.md`). The entry: `grep -n "FR-710" /home/user/AlexandrineOxiana/docs/review/final-review/final-review-list.md`.

## Why
A unit test once failed on GitHub at 23:51 UTC because it read the real clock. Others may fail at the end of a day, a month or a year, where the local date differs from the UTC date, or at a change of the clocks. And behind such a test there may be a real fault in the app (a date shown by UTC to a person in another time zone). Find them now, not on the day.

## What to build
1. **A clock shift for a test run**, committed as `scripts/clock-shift.mjs` with a comment at its top saying how to use it, and loaded by `NODE_OPTIONS="--import <absolute path> …"` (check that it takes effect in Vitest's workers for every package, in the node and the jsdom environment alike; if `--import` does not reach them, find what does — an environment variable read by a `setupFiles` entry is acceptable ONLY if it is inert when the variable is unset; say what you chose). It replaces `Date` so that, in each test file's process, the clock starts at a chosen instant (environment variable, an ISO time) and runs on from there: `Date.now()`, `new Date()` with no argument, and `performance.timeOrigin`-independent code keep working; `new Date(value)`, `Date.UTC`, `Date.parse` and a fake-timer install by a test (`vi.useFakeTimers`, `vi.setSystemTime`) behave as usual. Unset, nothing changes. It has a small test of its own under `scripts/` if the scripts' tests have a place for it (`pnpm test:scripts`: read how those tests are found).
2. **The experiment.** The instants, each file starting there:
   - A: an ordinary day, 23:59:57 UTC, `TZ=UTC`;
   - B: 31 December, 23:59:57 UTC, `TZ=UTC`;
   - C: `TZ=America/Chicago`, 20:00 local on an ordinary day (the local date is a day behind UTC);
   - D: `TZ=Pacific/Auckland`, 08:00 local (a day ahead of UTC);
   - E: 31 January, 12:00 UTC (a month added to it overflows);
   - F: `TZ=America/Chicago`, the night the clocks change in March, 01:59:57 local.
   **First a survey by reading:** every test file and every product file that reads the real clock in a way a date boundary can turn over (`new Date()`, `Date.now()`, a date cut from an ISO string, `getDate`/`getMonth`/`getFullYear`/`getDay`, `toLocale…`, "today", a number of days added). Run THOSE test files under all six. **Then the whole unit suite under A and B** (`pnpm test` at the root runs every package; find the per-package commands and run one package at a time), and under C if time allows.
   - The machine has 4 cores and five other agents are running single test files. Run the whole-suite passes at `nice -n 15` with at most 2 workers (`--maxWorkers=2`, or what this Vitest version calls it), one package at a time, nothing else of yours beside it.
   - **A failure counts only if** the file, run ALONE, fails under the shifted clock AND passes ALONE under the real clock. Anything else is load: note it in one line and move on.
3. **The mends.** For every test that the shifted clock turns over:
   - if the TEST reads the real clock where it should not: pin the clock in that test (the fake timers or the injected clock the file already uses), so that it passes under every instant above. Never widen an assertion to make it pass.
   - if the PRODUCT is wrong (a date shown, stored or compared wrongly at that instant or in that zone): do NOT mend it. Keep a test that shows it, marked `it.fails` with a comment naming FR-710, and put it under NEEDS A RULING: what a researcher would see, where (file:line), in which zone and hour, and the smallest mend. These are the most valuable finds: look for them (what the screens call "today", dates in file names of exports and backups, retention and destruction dates, "N days ago", the audit log's times as shown).
   One commit for the script, one per package of mended tests.

## Must not change
Product code; `.github/`; the suite's configuration, beyond what point 1 needs and proves inert. No test loosened, skipped or deleted.

## Report: `task-R22-k-report.md`
The survey's list (file, what it reads, which instants can turn it); a table instant × package: files run, failures that counted; each mend; NEEDS A RULING; what you did not run and why; how to repeat the experiment in three lines. Final message at most 150 words.
