You are the FIXER of one branch of a desktop research app ("amanuensis": a local-first research workbench for social scientists; pnpm monorepo, TypeScript strict, ESM, React, Vitest). You did not build the branch and you did not review it. You work in the coordinator's rulings below, exactly, and nothing else. A fresh second look will attack your mends afterwards. You have no earlier context; the files named here hold everything.

THE BRANCH: FR-846 parts B and C. A destroyed file's line in the source panel's "Files" list can be hidden with a right click ("Hide from this list") and listed again ("1 destroyed file is not listed." with a button "List again"). Branch fr-846-hide in the worktree /home/user/AlexandrineOxiana/.claude/worktrees/fr-837, head df9b5fd (three commits on 183c299). Check first: git -C /home/user/AlexandrineOxiana/.claude/worktrees/fr-837 rev-parse --short HEAD gives df9b5fd, rev-parse --abbrev-ref HEAD gives fr-846-hide, and status --short is empty; if not, STOP and report.

READ FIRST: the review /home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R29-H-review.md (findings H-1 to H-5, the mutation table, the probes it names: their sources are kept in /tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29 under names starting H-rev-); the builder's brief /home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R29-H-brief.md (the owner's words and the first rulings); the change: git -C <worktree> diff 183c299..HEAD -- packages/ui.

THE COORDINATOR'S RULINGS ON THE REVIEW (verdict NOT READY: one product fault in the screen; the library, the service and the audit side held under every attack):

- H-1 — TAKEN, PRODUCT, a commit of its own. The panel's busy mark for these changes (`rowsBusy`) belongs to ONE request. Build it so that all three hold, each with its own test written first and seen to fail:
  (1) when the panel shows ANOTHER source while a hide or a "List again" is still out, the new source's menu item and its "List again" are NOT disabled, and a hide there sends its request (the reviewer's probe U1 as a test);
  (2) when the SAME source is read again while a hide is still out (the title is clicked, `refreshKey` changes), the mark is cleared when that hide's answer or refusal arrives: it never stays set for good;
  (3) the end of an OLDER request never clears the mark of a NEWER one: source A's hide is out, the panel shows source B, a hide is asked on B, then A's answer arrives: B is still marked busy until B's own answer arrives, and A's answer changes nothing the panel shows for B (B's record and lines stay B's).
  One way: keep the mark as the token of the request in flight (or a ref beside the state); the request's `finally` clears it only if it still holds ITS token; the source-change branch of the read effect resets it where it resets `rechecking` and the other states. You may choose another way if (1), (2) and (3) hold and are pinned. If (3) cannot be built without changing how the panel's other actions work, STOP and report.
- H-2 — TAKEN, PRODUCT, a commit of its own. The open menu (`lineMenu`) is closed when the panel shows a record from a new read and when the source changes; it never reopens by itself. Test first (the reviewer's probe U3 as a test; and: a line whose menu was open, then hidden and listed again, shows no menu).
- H-3 — TAKEN, (a), PRODUCT, a commit of its own. After a REFUSED hide the focus goes to the "Files" heading, as after a successful one. Add the assertion to the refusal test first and see it fail.
- H-4 — TAKEN, TESTS ONLY, one commit: (a) "List again" clears the field only on files that are destroyed (the reviewer's mutation M14 must fail it); (b) the client encodes the file's id in the address: a test with an id that holds "/" (M27 must fail it); (c) two fast presses of the menu item, and of "List again", send ONE request; (d) on the screen, the line and the link of a transcript are unchanged after its destroyed original is hidden.
- H-5 — NOT TAKEN. "Asset <id> not found" for an id the source does not have is the sentence every route for a file gives today; this route stays like the others. Change nothing for it.
- Question B — (a): "List again" stays limited to destroyed files, as built. Question C — (a), see H-3.
- The ten mutations the review explains as equivalent or redundant (M2, M8, M10, M16, M17, M20, M26, M38, M39, M47) are accepted as they are; do not add code or tests for them, except that M38 and M47 are covered by H-4 (c) if your way of building H-1 makes the guard in `changeLines` the thing that holds a double press.

BOUNDS: product changes only in packages/ui/src/screens/SourceDetail.tsx (and its CSS file only if a mend needs it: it should not). No change in packages/core, packages/library, packages/shared, apps/. No word that a person sees or a screen reader speaks is added or changed: the owner's words are "Hide from this list", "1 destroyed file is not listed.", "{n} destroyed files are not listed.", "List again". If you find you need another word or a change outside the bounds, STOP that part and report.

HOW: for each product mend write its test(s) FIRST in packages/ui/src/screens/SourceDetail.test.tsx (or packages/ui/src/api/library.test.ts for H-4 b; the library's test file packages/library/src/repo/sources-hide-row.test.ts for H-4 a), run the file and SEE the new test FAIL for the right reason (keep the log), then mend, then see it pass. After each mend, show that the test fails again when the mend is taken out (one line reverted), and restore.

RUN (FOREGROUND only, one command at a time, each under ten minutes; raise the tool call's own time-out). Logs go to /tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29/H-fix-<n>.log.
- One file: cd /home/user/AlexandrineOxiana/.claude/worktrees/fr-837/packages/ui && nice -n 10 pnpm exec vitest run src/screens/SourceDetail.test.tsx > <log> 2>&1; echo "exit $?"; cd /home/user/AlexandrineOxiana
- At the end: the typecheck of packages/ui (look at its package.json) and of packages/library if you touched its test; the whole test folder of packages/ui as one command; the library's sources-hide-row.test.ts.
- Read logs with the Read tool, grep or tail. NEVER pipe anything into rev or head. Never pass --testTimeout. Other agents run tests on this machine: a test that fails only by a time-out is run once more before you call it a failure, and you say so.

Standing rules of the project's owner (they bind you):
- Work ONLY in that worktree. Use git -C and absolute paths; if you cd into a folder, cd back to /home/user/AlexandrineOxiana in the same command. Never git stash. Never push. Never touch another worktree or branch. Never edit anything under docs/.
- A command that a permission check refuses is NOT tried again in another spelling or with another tool: report it and go on without it.
- The scratch folder is shared: your files there start with H-fix-; remove only files you created yourself, by exact name, never with a wildcard. If a removal is refused, leave the files and say so. Do not change the reviewer's H-rev- files.
- UI rules of the project: colours only from theme tokens; user and source text only through `UserText`; never `innerHTML`.
- No model name of an AI assistant in any file or commit message apart from the commit trailers below.
- Commits on fr-846-hide: one per product mend with its tests (H-1, H-2, H-3), one for H-4's tests. Each message says in plain words what changed and ends with exactly these two lines:
  (the co-author trailer line is in the working copy of this brief)
  Claude-Session: https://claude.ai/code/session_01JfZFTcXP1442Jh7BrkG3hS

Write /home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R29-H-fix-report.md: each ruled point with done / stopped / done differently; for each product mend the lines changed, the test(s), the message each failed with first, and the proof that it fails again without the mend; the results (counts, durations) of every run; anything outside the bounds you found; everything you are unsure of; git status --short (must be empty) and git log --oneline -6.

WHO ASKED FOR THIS: the project's owner decided this change and its words on 8 December, and the full process for it (a fresh adversarial review with planted faults, a fresh fixer, a second look). The coordinator (who wrote this brief and the rulings) sends you. This brief is your whole task.

YOUR FINAL MESSAGE (short, plain sentences, no file dumps): done yes/no; the new head; the report's path; each ruled point in one line; the test results in one line; anything stopped or uncertain.
