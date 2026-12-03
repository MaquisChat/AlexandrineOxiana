# Round 23, batch D2: keep UTC, and say so (decision 37 = (c); Ruling R824). Report

Status: **DONE.** Branch `r23-d-utc`, worktree `.claude/worktrees/kg-3a`, base 755451f, head **a7bc58a**. Not pushed. `git status --short` is empty.

| commit | what |
|---|---|
| f8e6893 | core: `eventStamp`/`eventDay` take the instant alone and add " UTC"; `eventDayForFolderName` (bare); `eventZone` removed. Every library caller follows. |
| faeb456 | ui, service, cli: "Withdrawn on", the evidence popover, the Audit log's and `verify-audit`'s "found altered on" say UTC. The zone plumbing D added for these places is removed. |
| a7bc58a | `eventDay` is now `eventStamp` without its time, so mutation (i) reaches every place. A Chicago-evening case is added to each library table. |

## 1. Core (`packages/core/src/dates.ts`)
- `:38` `eventStamp(at)` gives `YYYY-MM-DD HHmm UTC`, using `formatModified(…, "UTC")` plus " UTC".
- `:46` `eventDay(at)` gives `YYYY-MM-DD UTC`: it is `eventStamp` with the time taken out.
- `:52` `eventDayForFolderName(at)` gives the bare UTC day, for the source folder's date only.
- No project zone and no computer zone enter any of the three.
- `formatModified`, `dayIn` and `dateRuleZone` are untouched (`dates.ts` still re-exports `dateRuleZone` for GovernanceSettings).
- `eventZone` is removed from `model/project.ts` and from the `dates.ts` re-export. `index.ts` exports `eventDayForFolderName`.
- The head comment (`:1-10`) records decision 37 = (c): a date with "UTC" is UTC; a date without it is the project's day (else the computer's).

## 2–3. The callers (each now passes only the instant)
- Sentences:
  - `library/repo/fieldwork.ts:456`: "…was withdrawn on 2026-12-04 UTC…"
  - `ui/screens/Fieldwork.tsx:500`: "Withdrawn on 2026-12-04 UTC"
  - `ui/components/FieldEvidencePopover.tsx:91`: "recorded 2026-12-04 UTC"
- Labels:
  - `import/attach.ts:211`: "pdf added 2026-12-03 0215 UTC". `addedLabel(repo, kind)` no longer takes a project; it still reads the repository's clock.
  - `repo/review.ts:791`: "free copy …", "fetched copy …", "library copy 2026-12-03 UTC".
  - `capture/link-capture.ts:400` and `capture/profile-capture.ts:1178`: "platform-metadata … UTC".
  - `capture/browser-capture.ts:166`: "page screenshot/snapshot <day> UTC".
  - `import/bulk/run.ts:2698` and `import/bulk/review.ts:192`: "<kind> added … UTC".
- Folder date: `repo/sources.ts:395-397`. `folderDate(d, p)` uses `eventDayForFolderName`, so it is back to the base's two parameters.
- D's choices about which clock each place reads (the repository's injected clock) are unchanged.
- Audit log:
  - `ui/screens/AuditLog.tsx:27,37`: "The audit log was found altered on 2026-12-03 UTC (recorded when the library was opened)."
  - `apps/cli/src/commands/maintenance.ts:43,47`: "  the audit log was found altered on 2026-12-03 UTC."
  - The command line still prints one line per day (the `Set` over the day strings). The `--json` field `alteredAt` stays the raw instant.
  - **Addition:** an alteration time that cannot be read is shown as before (`slice(0, 10)`) rather than going through `eventDay`, which would throw `RangeError` and break the screen or the command. The audit events come from a log that may have been tampered with. A test covers this on the screen. This guard is my addition, not in the brief.
- Researcher-visible sentences: only " UTC" is added after the day or time at the places above. No other words changed.

## 4. Removed (only what batch D introduced)
- `apps/library-service/src/routes/fieldwork.ts`: the consents read no longer carries `timeZone`.
- `routes/sources.ts`: `record(sf)` is back to `sourceRecord` alone, at all four call sites.
- `packages/shared/src/api/sources.ts`: `SourceRecordExtras.timeZone` is removed.
- `packages/ui/src/api/governance.ts`: the `timeZone` on the `consents` answer type is removed. `GovernanceFile.timeZone` (FR-808) is kept.
- UI props and state:
  - `Fieldwork.tsx`: the `projectZone` state is gone.
  - `FieldEvidencePopover.tsx` and `VerificationBadge.tsx`: the `timeZone` prop is gone.
  - `SourceDetail.tsx:522` and `ReviewQueue.tsx:1491`: the pass-through is gone.
- The diff against 4fd348d of VerificationBadge, SourceDetail and ReviewQueue is now empty.
- **Acceptance check:** `git diff 4fd348d HEAD -- apps/library-service/src/routes/fieldwork.ts apps/library-service/src/routes/sources.ts packages/shared/src/api/sources.ts` is empty.
- FR-808 is untouched: the governance route, `shared/api/governance.ts`, `GovernanceSettings.tsx` and its tests (102 passed).
- No D-introduced stand-in had to change: D's MSW stand-ins in `test/` had no zone. Nothing outside D's code was removed.

## 5. Labels that become file names (checked before changing)
- **Nothing parses or matches a label.** I searched product code for `added \d`, `copy \d`, `metadata \d`, label comparisons, label sorts and `" - "` splits of file names; there are none. D's earlier search of every date regex agrees. The label exists only as `OriginalAssetInput.label` and the file name made from it (`repo/assets.ts:359`). The latest platform snapshot is chosen by `metadata.capturedAt`, not by name.
- **The "(2)" suffix:** `withCollisionSuffix` puts it before the extension, after " UTC". This is tested: two files in the same UTC minute are named "… - pdf added 2026-11-01 0630 UTC.pdf" and "… 0630 UTC (2).pdf".
- **The sanitizer keeps " UTC":** `sanitizeSegment` changes only illegal characters, bidi controls, runs of whitespace and trailing dots or spaces.
- **Length:**
  - `originalFileName` cuts the whole "<source> - <label>" stem to 246 bytes (255 minus room for `.enc` and " (99)") and ends it with "…".
  - With a very long source name, the label's end, now including " UTC", can be cut. The date could be cut the same way before. Nothing reads it back. The four extra bytes come out of the source-name part only when the name is near the limit.
- **Mixed folders:** files added before this change keep their labels without "UTC" (R: nothing stored is rewritten). New ones carry it.
- Nothing breaks, so nothing on this point is under NEEDS A RULING.

## 6. Tests (each seen failing first)
How each test was seen failing:
- The core test failed against the old `dates.ts` (6 of 7 failed).
- For the library, service and UI tests I wrote the tests first. I then put the product files back at 755451f, ran the tests and saw them red, and then restored my change (a patch in my own scratchpad; no stash).
- The service tests and the AuditLog and CLI tests failed against the unchanged product directly.

The tests:
- **core `dates.test.ts`** (7 tests):
  - Instants just before and just after UTC midnight, plus the Chicago-evening and Auckland-morning instants: `eventStamp`, `eventDay` and `eventDayForFolderName`, with string and `Date` input.
  - The functions take one argument, and `eventZone` is gone from `project.ts` and `dates.ts`.
  - The year 0999 form: "0999-01-01 UTC", the bare "0999-01-01", and "0042-06-30 1234 UTC".
  - The D cases (project zone, computer zone, "names no zone counts as unset") are replaced: those rules no longer apply here.
- **Library.** Each place's D table of four zone cases is replaced by three cases:
  - a Pago Pago computer with the project set to Pacific/Kiritimati at 2026-12-03T10:30Z;
  - the reverse (a Kiritimati computer, the project set to Pago Pago);
  - a Chicago computer at 20:00 on 3 December (02:00Z on the 4th).
  - At 10:30Z it is the 4th in Kiritimati and the 2nd in Pago Pago, so the UTC day differs from both the project's day and the computer's. Each case expects the UTC string with the word.
  - The test files: `repo/fieldwork.test.ts` ("FR-710: the review's sentence dates a withdrawal by the UTC day, saying so …"), `repo/review-held.test.ts`, `import/attach.test.ts`, `capture/link-capture.test.ts`, `capture/browser-capture-legal.test.ts`, `capture/profile-capture.test.ts`, `import/bulk/bulk.test.ts` (the bulk merge and the review merge).
  - Folder date, `repo/date-zone.test.ts`: the same two Pacific cases expect the bare `2026-12-03` and `not.toMatch(/UTC/)`. These failed first, because D's code gave the project's day.
- **Existing tests changed, and why:**
  - `review-held.test.ts`:
    - "a free copy fetched in the app's own window…" (`:707`) and "a service's free copy stays…" (`:712-713`): the format regex now ends with ` UTC\.pdf`.
    - D's four FR-807 cases: replaced, as above.
  - `attach.test.ts`:
    - D's four cases: replaced.
    - "FR-807: a new source's capture instant and its folder's date come from the repository's clock…": the folder is now `2026-12-04` (the bare UTC day), not D's Chicago `2026-12-03`. The test's point, the repository's clock, is kept.
    - D's "on the night the clocks go back, the repeated hour gives the same label; … (2)" is replaced by two tests:
      - "two files added in the same UTC minute get the same label; the second file's name takes " (2)" after the word UTC";
      - "an hour that repeats on the clock in Chicago … is two different UTC labels".
      - In UTC there is no repeated hour, so D's test no longer described anything.
  - `link-capture.test.ts`:
    - "a second capture … adds a dated snapshot" (`:237`): the regex now carries ` UTC`.
    - "FR-807: a capture and a refreshed snapshot take their instant and their label from the repository's clock…": the label is now "2026-12-04 0315 UTC" (it was D's Chicago "2026-12-03 2115").
    - D's four cases: replaced.
  - `browser-capture-legal.test.ts`:
    - D's describe is renamed "FR-807, decision 37 (c): a page joined to a downloaded source is labelled with the UTC day it was captured, saying so", with the cases replaced.
    - "the page's label day and the stored instants come from the repository's clock…": the label is now "page screenshot 2026-12-04 UTC".
  - `profile-capture.test.ts` and `bulk.test.ts`: D's cases replaced.
- **Service:**
  - `fieldwork-governance.test.ts`: D's "FR-807: the consents' read says the project's time zone…" is replaced by "FR-807, decision 37 (c): the consents' read carries no time zone…". With a zone set, the answer is exactly `{ consents, complete }`.
  - `records.test.ts`: D's source-record zone test is replaced by "…the source record carries no time zone…", checked on GET, both PATCHes and recheck.
  - Both failed first. D's FR-808 governance test is kept.
- **UI:**
  - `Fieldwork.test.tsx`: D's five cases (FR-710) are replaced by three, the same three as the library. The process zone is set through `process.env.TZ`. The stand-in still sends the old `timeZone`, as an older service would, and it is not read.
  - `SourceDetail.test.tsx`, describe "FR-807: the day a field's evidence was recorded": D's five cases are replaced by the same three.
  - `ProjectReviewQueue.test.tsx`: D's Auckland test is replaced by "a Pago Pago computer, the project set to Pacific/Kiritimati, evidence at 10:30 UTC on 3 December: "recorded 2026-12-03 UTC"".
  - `AuditLog.test.tsx` (new tests):
    - "FR-807: a computer in Pacific/Kiritimati / Pacific/Pago_Pago reads "found altered on 2026-12-03 UTC"" (2 tests).
    - "an alteration whose recorded time cannot be read is shown as written…": it failed against the unguarded `eventDay(at)` with `RangeError`.
    - The screen has no project zone to set.
- **CLI `cli.test.ts`**, "FR-807: verify-audit says the day of an alteration in UTC, saying so, on a computer in any zone" (new):
  - The alteration is recorded by a `list` run whose clock is shifted to 10:30Z on 3 December (`NODE_OPTIONS=--import scripts/clock-shift.mjs` in that child's environment).
  - `verify-audit` is then run under `TZ=Pacific/Kiritimati` and under `Pacific/Pago_Pago`. In each zone it prints exactly one line, "  the audit log was found altered on 2026-12-03 UTC.", and the `--json` `alteredAt` stays the raw instant.
  - It failed first (received "…on 2026-12-03.").
  - The CLI has no project-zone input for this sentence.
- The existing loose regexes (`Fieldwork.test.tsx:244` `/Withdrawn on 2026-11-11/`, `AuditLog.test.tsx:139`, `cli.test.ts:760`) still match and are unchanged. Stored sentences in stand-ins (`dialogs.r145.test.tsx:289`, `ProjectReviewQueue.test.tsx:46`) are left as they are: they stand for text stored before the change.

### Mutations (not committed; restored, `git status` clean)
- **(i) `eventStamp` without the word.**
  - Red: core 5/7; library fieldwork 2, review-held 4, attach 4, link-capture 4, browser-capture-legal 3, profile-capture 2, bulk 4; UI Fieldwork 3, SourceDetail 3, ProjectReviewQueue 1, AuditLog 2; CLI FR-807 1.
  - date-zone stays green, as it should (the folder name is bare).
  - Every label place goes red, including the `eventDay` labels (free copy, page screenshot), because `eventDay` is derived from `eventStamp` (commit a7bc58a). That table was run before the Chicago cases were added. The Chicago case at each place also turns red under (i).
- **(ii) `eventDay` reading the computer's zone** (`formatModified(instant(at))` with no zone), run under `TZ=America/Chicago AO_CLOCK_AT=2026-12-04T02:00:00Z` with the clock shift.
  - Red: core 3; library fieldwork 1, review-held 1, browser-capture-legal 2 (the Chicago cases and the repository-clock test); UI Fieldwork 3, SourceDetail 3, ProjectReviewQueue 1, AuditLog 2 (the UI tests set their own `TZ`); CLI FR-807 1 (it said "2026-12-04 UTC" under Pago Pago).
  - The library's Pacific cases stay green under (ii) in a Chicago process: the mutation reads the process's zone, not the repository's `tz`, and 10:30Z is the same day in Chicago. Their Chicago case catches it.

## 7. UTC shown to a person without saying so (a list; nothing changed)
The time is 8 pm on 3 December in US Central, which is 2026-12-04T02:00Z.
- `packages/ui/src/screens/AuditLog.tsx:448`: the Audit log table's "When" cell, `{e.at}`. It shows the raw stored instant, "2026-12-04T02:00:00.000Z", so it reads the 4th. Only the trailing "Z" means UTC.
- `AuditLog.tsx:82` (`WhenCell`, the same raw instant) and `:85`: "Happened <occurredAt as stored>; recorded late on 2026-12-04T02:00:00.000Z".
- `AuditLog.tsx:116`: an attention mark's " on <occurredAt>", the stored instant shown raw (e.g. "on 2026-12-04T02:00:00.000Z").
- `packages/ui/src/screens/GovernanceSettings.tsx:1584-1585`: a destruction certificate's backups lines, `<time>{line.at}</time> — <text>`. `line.at` is the certificate's or amendment's stored `at` (`shared/api/destruction.ts:129`), shown as written. If it is an ISO instant, it reads "2026-12-04T02:00:00.000Z — …".
- `apps/cli/src/commands/maintenance.ts:44`: the `--json` `alteredAt` of `verify-audit` (raw instants). This is machine output, listed only for completeness.
- Not listed, as not UTC:
  - `governanceModel.ts:288` slices the protocol's own date text, not an instant.
  - The `toLocaleString` places (TranscriptViewer, ExtensionPairing) and the Zotero back-off sentence are local time.
  - `api/capture.ts:416,420`, `useHighlightMaking.tsx:363` and `governanceModel.ts:319` produce stored instants, not text a person reads.

## NEEDS A RULING
None. One point to confirm: the guard for an unreadable alteration time (point 3) is my addition.

## e2e
I searched `e2e/` for `added 20`, `Withdrawn on`, `withdrawn on`, `copy 20`, `recorded 20`, `altered on`, `platform-metadata 20` and `screenshot 20`. The only hit is an unrelated file name (`watched-folders.spec.ts:557`, "Ana's conflicted copy 2026-11-13"), so nothing needed adapting. The browser suite was not run.

## Runs (foreground, one file at a time, `nice -n 10`)
- **Real clock:**
  - core: dates 7, naming 119, model 27
  - library: fieldwork 35, review-held 70, date-zone 4, attach 82, link-capture 71, browser-capture-legal 6, profile-capture 69, bulk/bulk 134, review-held.linked 6, browser-capture-fallback 1, attach-asked-to-wait 12, service-support 31
  - service: fieldwork-governance 30, records 10, review-queue 23, server 169 (+1 skipped, as before)
  - ui: Fieldwork 39, SourceDetail 50, ProjectReviewQueue 27, AuditLog 23, VerificationBadge 39, ReviewQueue 130, dialogs.r145 42, GovernanceSettings 102, governance.firstReads 37
  - cli: cli.test.ts 45 (the whole file, 8 min)
  - All passed, 0 failed.
- **Chicago evening** (`AO_CLOCK_AT=2026-12-04T02:00:00Z TZ=America/Chicago`, clock-shift), the 15 files of point 6: core dates 7; library fieldwork 35, review-held 70, date-zone 4, attach 82, link-capture 71, browser-capture-legal 6, profile-capture 69, bulk 134; service fieldwork-governance 30, records 10; ui Fieldwork 39, SourceDetail 50, ProjectReviewQueue 27, AuditLog 23. All passed. The CLI FR-807 test alone (`-t`) passed 1.
- **Tokyo morning** (`AO_CLOCK_AT=2026-12-03T23:30:00Z TZ=Asia/Tokyo`), the same 15 files: the same counts, all passed.
- `pnpm -r typecheck`: no errors in any package. `pnpm --filter @ao/ui build`: built.
- No failure under load was seen. No CSS and no log call was touched.
- My scratch files (two patches, two copies of `dates.ts`, one copy of `AuditLog.tsx`, a run script) are in my session's own scratchpad, not a shared folder. Nothing was removed.
- One slip, put right: while seeing the Chicago cases fail against 755451f, a `git checkout HEAD -- packages/library/src` threw away my uncommitted additions of those cases. I added them again, identically, and ran them green before committing a7bc58a. The red run had been made with them in place.
