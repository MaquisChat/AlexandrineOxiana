# Round 23 — common brief for reviewers (Ruling R811)

**Read `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/r21-review-common.md` IN FULL first, then `r22-review-common.md` in the same folder: they are your common brief, and every rule in them binds you.** This file only says what differs in round 23.

- The batch's brief is `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R23-<letter>-brief.md`; the implementer's common brief is `r23-common.md`; the implementer's report is `task-R23-<letter>-report.md`. Your review goes to `task-R23-<letter>-review.md` in the same folder. The range to review is `4fd348d..HEAD` of the branch your dispatch names.
- **Tests run in the FOREGROUND only**: one command at a time, single test files at `nice -n 10`.
- **Refused commands and scratch files**: you remove ONLY files you created, each by its exact name, never with a wildcard; a command that a permission check refuses is NOT tried again in another spelling or with another tool; if a removal is refused, LEAVE the files and say so. Every mutation you try in the worktree is undone with `git checkout -- <file>` (never `git stash`), and `git status --short` is empty when you finish.
