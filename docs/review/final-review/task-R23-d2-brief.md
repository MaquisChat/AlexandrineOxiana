# Round 23, batch D2 — the owner chose "keep UTC, and say so" (decision 37 = (c); Ruling R824)

You are a FRESH implementer. Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/kg-3a`, branch `r23-d-utc`, head 755451f (the verified join of round 23). Work only there. Your batch letter is `d2` (report: `task-R23-d2-report.md`).

## Read first, in this order
1. `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/r23-common.md` (it sends you to `r21-common.md` and `r22-common.md`; every rule binds you). One difference: your base is 755451f, not 4fd348d.
2. `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R23-d-brief.md` and the report `task-R23-d-report.md` (both its parts): what batch D built. You change D's answer; you do not start over.
3. The code: `packages/core/src/dates.ts`, `eventZone` in `packages/core/src/model/project.ts`, and every caller (`grep -rn -E "eventStamp\(|eventDay\(|eventZone\(" packages/*/src apps/*/src`).

## The situation
Where the app writes "the day something happened" for a person to read, it used the UTC day; in the evening in the US that is tomorrow's date (fault FR-807). Batch D moved those places to the project's time zone (else the computer's) through one function, `eventZone`. **The owner has now decided otherwise: the dates stay in UTC, and each place says so with the word "UTC".** Batch D's second fault, FR-808 (the Governance screen's capture card follows the engine's zone for protocol dates), is NOT touched by this: it stays exactly as D built it.

## What to build

1. **The one function family writes the word.** In `packages/core/src/dates.ts`:
   - `eventStamp(at: Date | string): string` gives `YYYY-MM-DD HHmm UTC` (the UTC day and time, then a space and `UTC`).
   - `eventDay(at: Date | string): string` gives `YYYY-MM-DD UTC`.
   - one more function, named so that its one use is plain (your name; e.g. `eventDayForFolderName`), gives the bare UTC day `YYYY-MM-DD`, for the source folder's date only.
   - No project and no computer zone enter any of the three. `eventZone` in `model/project.ts` is removed (and its export). `formatModified`, `dayIn`, `dateRuleZone` are untouched.
   - The comments say what holds now: the owner's decision 37 is (c); a date with "UTC" is UTC; a date without is the project's day (else the computer's).
2. **Every caller follows.** The places are (line numbers of 755451f):
   - sentences: `packages/library/src/repo/fieldwork.ts:456` (the stored review sentence, "…was withdrawn on 2026-12-04 UTC…"), `packages/ui/src/screens/Fieldwork.tsx:503` ("Withdrawn on 2026-12-04 UTC"), `packages/ui/src/components/FieldEvidencePopover.tsx:91` (the day in the evidence pop-up);
   - labels (a label is shown on screens AND becomes a file name): `packages/library/src/import/attach.ts:211` ("pdf added 2026-12-03 0215 UTC"), `repo/review.ts:791`, `capture/link-capture.ts:400`, `capture/profile-capture.ts:1178`, `capture/browser-capture.ts:166`, `import/bulk/run.ts:2698`, `import/bulk/review.ts:192`;
   - the folder date: `packages/library/src/repo/sources.ts:397` uses the bare function.
   What D did about WHICH CLOCK these places read (the repository's injected clock) stays.
3. **The Audit log's "found altered on <day>"** — `packages/ui/src/screens/AuditLog.tsx:33` and `apps/cli/src/commands/maintenance.ts:46` — shows a UTC day in a sentence: send it through `eventDay`, so it reads "…altered on 2026-12-03 UTC…". (Find how the command line gets its day and keep one day per line as today.)
4. **Remove what this makes unused** (only what batch D introduced; `git diff 4fd348d 755451f -- <file>` shows it): the `timeZone` D added to the consents read (`apps/library-service/src/routes/fieldwork.ts`) and to the source-record answers (`apps/library-service/src/routes/sources.ts`, `packages/shared/src/api/sources.ts`), their stand-ins and tests, and the UI props that only carried a zone to the two places of point 2 (`VerificationBadge.tsx`, `SourceDetail.tsx`, `ReviewQueue.tsx`, `Fieldwork.tsx`, `FieldEvidencePopover.tsx`). **Keep** everything of FR-808: `GET /projects/:id/governance` carrying `timeZone`, `packages/shared/src/api/governance.ts`, `packages/ui/src/api/governance.ts`, `GovernanceSettings.tsx` and their tests. **Acceptance check:** `git diff 4fd348d HEAD -- apps/library-service/src/routes/fieldwork.ts apps/library-service/src/routes/sources.ts packages/shared/src/api/sources.ts` shows no zone left. If removing something would touch code D did not introduce, leave it and say so.
5. **Labels that become file names: check before you change.** Find out and report: is a label of these kinds parsed or matched anywhere (a pattern like `added \d{4}-…`, a sort, a comparison of two labels, the "(2)" a second file of the same minute gets)? does the file-name sanitizer keep " UTC"? is there a length limit the four added characters could cross? If something would break, STOP on that point and put it under NEEDS A RULING with what you found; build the rest.
6. **Tests, each seen failing first.**
   - core: the three functions, with instants on both sides of UTC midnight; the year 0999 form as today.
   - for EVERY place of points 2 and 3, a test that pins the string with the word, in a project whose own time zone is set to one where the day differs (e.g. `Pacific/Kiritimati` and `Pacific/Pago_Pago`), and with the computer's zone not UTC where the test can set it: the string is the UTC one. These replace D's project-zone cases (name each test you change or remove, and why).
   - the folder date: bare, no word.
   - Mutations to try and report (do not commit them): (i) `eventStamp` without the word → which tests go red (every label place must); (ii) `eventDay` reading the computer's zone → red under `TZ=America/Chicago` with the clock shift script at an evening hour (`scripts/clock-shift.mjs`; its head says how).
7. **A list, not a mend.** Search the UI (`packages/ui/src`) and the command line (`apps/cli/src`) for other places where a UTC day or time is shown to a person without saying so (`toISOString().slice(0, 10)`, `.slice(0, 10)` on a stored instant, `formatModified(` with no zone or "UTC", and the like). Do NOT change them. Give the list in your report: file:line, the sentence or cell, and what a person in US Central would read at 8 pm.

## Must not change
- Anything that today reads the project's zone or the computer's: the export's "lost on …", the names of exports, backups and certificates, "(restored …)", every date rule and the policy engine (R160), the capture card (FR-808). These stay as they are; that is the owner's choice ("dates stay as they are").
- A citation's "accessed" day and any exported, machine-read format.
- Anything already stored in a library: no label, file name or sentence is rewritten.
- Every sentence other than the addition of " UTC" after a day or a time at the places named.
- Batches T and L (the tests, the library's lock) that are in your base.

## Runs to report
The test files of every package you touch that exercise these places (name them), `pnpm -r typecheck`, the UI build, and the files of point 6 under the clock shift (Chicago evening; Tokyo morning). e2e: search `e2e/` for a label or sentence you changed (`added 20`, `Withdrawn on`, `copy 20`) and adapt any expectation; do NOT run the browser suite (the coordinator runs it once, after the join).

## Report and final message
`/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R23-d2-report.md`: what changed with file:line; each test and that it failed first; the mutations; the answer to point 5; the list of point 7; anything under NEEDS A RULING; the runs with their counts. Commit on `r23-d-utc` (do not push). Final message at most 150 words: the head commit, the counts, what is uncertain.
