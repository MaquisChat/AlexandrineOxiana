# Brief: FR-846 part A — a destroyed file's line in a source's "Files" list (lighter process)

You build one small screen change in a desktop research app ("amanuensis": a local-first research workbench; pnpm
monorepo, TypeScript strict, ESM, React, Vitest). You have no earlier context; this brief is your whole task.

## Where
- Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-837`, branch `fr-846-row-words`, head 4a42077. Check
  first: `git -C <worktree> rev-parse --abbrev-ref HEAD` gives `fr-846-row-words`, `rev-parse --short HEAD` gives
  4a42077, `status --short` is empty. If not, STOP and report.
- Product file: `packages/ui/src/screens/SourceDetail.tsx` (the "Files" list, about lines 730-742). Test file:
  `packages/ui/src/screens/SourceDetail.test.tsx`. No other file changes.

## What is wrong today
After "Destroy raw data" a file's record stays in the source with `status: "destroyed"` and `destroyedAt` (an ISO
time). The "Files" list still shows such a file like any other: name, kind, size and "encrypted". The size is the
size of a file that is gone.

## What to build (the owner has decided these words; change none of them)
For an asset whose `status === "destroyed"`:
- the line shows the file's name exactly as now (through `UserText`), then the muted part reads
  `{kind} · destroyed on {date}`, for example `audio · destroyed on Dec 7, 2026`;
- `{date}` is `destroyedAt` formatted with the screen's existing formatter `ACQUIRED_DATE` (the one the
  "Fetched on" words use), so it reads "Dec 7, 2026";
- when `destroyedAt` is missing or is not a valid date, the muted part reads `{kind} · destroyed`;
- the size and the word "encrypted" are NOT shown on that line;
- the `<AcquiredLine>` under it stays as it is.
Every other line is unchanged, character for character. No new colour, no new class, no dimming, no strike-through,
no button, no link, no menu. The `Asset` type of the screen keeps unknown fields, so `status` and `destroyedAt`
reach the screen today; read them narrowly (`typeof … === "string"`), without widening a type elsewhere.

## Tests first (in `SourceDetail.test.tsx`, following the file's own set-up for a source with files)
1. "a destroyed file's line says destroyed on its date and shows no size and no 'encrypted'": a source with one
   live asset and one destroyed, encrypted asset with `destroyedAt` at midday UTC of a fixed day (midday, so the
   local date is the same in every time zone the tests run in). Assert the destroyed line's text holds
   "destroyed on " and the formatted date, holds neither its size text nor "encrypted", and that the live line is
   exactly as before (its kind, its size).
2. "a destroyed file with no recorded date says destroyed": no `destroyedAt`; the line holds "destroyed" and not
   "destroyed on".
3. "the name of a destroyed file is shown as text": a name that contains markup (for example `<b>x</b>.m4a`) is
   shown as those characters, and no `b` element is made.
Write the three tests, run the file, and see tests 1 and 2 FAIL for the right reason before you touch the product
file (keep that log). Then make the change, see all pass.

## Run (FOREGROUND only, one command at a time, each under ten minutes; raise the tool call's own time-out)
`cd /home/user/AlexandrineOxiana/.claude/worktrees/fr-837/packages/ui && nice -n 10 pnpm exec vitest run src/screens/SourceDetail.test.tsx > /tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r28full/FR846A-<n>.log 2>&1; echo "exit $?"; cd /home/user/AlexandrineOxiana`
Then the package's typecheck and lint if the package has them (look at `packages/ui/package.json` scripts), each to
a log file the same way. Read logs with the Read tool, grep or tail. Never pipe into `rev` or `head`. Never pass
`--testTimeout`. Other agents run tests on this machine: a test that fails only by a time-out is run once more
before you call it a failure, and you say so.

## Rules that bind you
- Work only in that worktree; `git -C` and absolute paths; if you `cd`, `cd` back to `/home/user/AlexandrineOxiana`
  in the same command. Never `git stash`. Never push. Never touch another worktree or branch or anything under
  `docs/`.
- A command that a permission check refuses is not tried again in another spelling or with another tool: report it.
- The scratch folder is shared: remove only files you created, by exact name, never a wildcard; if a removal is
  refused, leave the files and say so.
- UI rules of the project: colours only from theme tokens; user and source text only through `UserText`; never
  `innerHTML`. No word a person sees other than the ones above is added or changed. If you find you need another
  word, STOP and report.
- No model name in any file or commit message apart from the commit trailers below.
- One commit on `fr-846-row-words` (the tests and the change together). The message says in plain words what
  changed and ends with exactly these two lines:
  (the co-author trailer line is in the working copy of this brief)
  Claude-Session: https://claude.ai/code/session_01JfZFTcXP1442Jh7BrkG3hS

## Report
Write `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R29-FR846A-report.md`: what changed (the lines), the
three tests and what each asserts, the failing log's name and message before the change, the results after (counts,
duration, slowest test), typecheck and lint results, anything uncertain, `git status --short` (must be empty).
Your final message is short: done yes/no, the new head, the report's path, the test results in one line, anything
uncertain.

The project's owner chose these words today (8 December) in the coordinator's question dialog and approved carrying
build 28 through. The coordinator sends you.
