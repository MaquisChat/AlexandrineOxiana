# Round 22 — common brief for implementers (Ruling R796)

**Read `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/r21-common.md` IN FULL first: it is your common brief, and every rule in it binds you.** This file only says what differs in round 22.

- Your base is build request 21 (commit e793996), or, for the two tasks of "a library folder that is gone" (G and U), the branch `r22-gone` (commit a9ebdbf). Your dispatch names it. Start with `pnpm install --frozen-lockfile` in your worktree.
- Your report is `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R22-<your batch letter>-report.md`; your own brief is `task-R22-<letter>-brief.md` in the same folder.
- New since round 21, and binding: **nothing identifying in a log line.** A log call hands its logger only what `apps/library-service/src/log-fields.test.ts` allows (an error goes through `errorLogFields(err)`; a fixed sentence through `kindNote`). If you add or touch a log call in the service, run that test file.
- A rule that your brief states as "as it was before" is tested against the base, row by row: write the table of cases from the old code, not from the sentence.
- Where your brief says "the existing way out remains" or you rely on it, prove it with a test.
