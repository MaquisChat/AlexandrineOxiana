# Round 23 — common brief for implementers (Ruling R811)

**Read `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/r21-common.md` IN FULL first, then `r22-common.md` in the same folder: they are your common brief, and every rule in them binds you.** This file only says what differs in round 23.

- Your base is build request 22 (commit 4fd348d). Your dispatch names your worktree and branch. Start with `pnpm install --frozen-lockfile` in your worktree.
- Your report is `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R23-<your batch letter>-report.md`; your own brief is `task-R23-<letter>-brief.md` in the same folder.
- **Tests run in the FOREGROUND only** (Ruling R804): one command at a time, single test files at `nice -n 10`, never a background run, never two runs at once. A long sweep of the coordinator's may be running on the machine: a test that fails only under load is reported as such, and run once more alone before you say so.
- **The shared scratch folder and refused commands** (Rulings R753, R803), restated: you remove ONLY files you created, each by its exact name, never with a wildcard; a command that a permission check refuses is NOT tried again in another spelling or with another tool; if a removal is refused, LEAVE the files and say so in your report.
- Commits end with the two trailers your dispatch gives you. Do not push.
