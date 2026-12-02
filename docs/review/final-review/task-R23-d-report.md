# Round 23, batch D: the day a date means (FR-807, FR-808; R811). Report

Status: **DONE_WITH_CONCERNS.** Every listed place is mended. The search found further places of the same class. Mending them would go past the limit of about 150 lines (product diff now: 104 insertions and 44 deletions, about 35 of them the move of `formatModified`), so they are under NEEDS A RULING.
Branch `r23-d-dates`, worktree `.claude/worktrees/kg-3a`, base 4fd348d, head **f8319a6**. Not pushed. `git status --short` is empty. No `.github/`, no Vitest configuration, no schema or migration was touched. No stored instant changed. No sentence's words changed.

Commits:
| commit | what |
|---|---|
| 195cf63 | core: `eventZone` beside `dateRuleZone`; `formatModified` moved into the new `dates.ts` with `dayIn`, `eventStamp`, `eventDay` (naming.ts re-exports it, so nothing else changed); `@ao/core/dates` export |
| ae0e52d | library: the stored review sentence "…was withdrawn on <day>." |
| 2c63b45 | library: "free copy / fetched copy / library copy <day>"; a source folder's date when no issued date is known |
| a30464c | library: "<kind> added YYYY-MM-DD HHMM" uses the repository's injected clock, in the zone |
| 8d3514b | library: a refreshed link's "platform-metadata YYYY-MM-DD HHMM"; a browser page joined to a download "page screenshot/page snapshot <day>" |
| cdac139 | ui: FR-808, the capture card's "today" |
| 7aca674 | ui + service: the Fieldwork screen's "Withdrawn on <day>"; the consents' read now also returns `timeZone` |
| f8319a6 | test: the repeated hour on the night the clocks go back |

## The one function, and the mutation that proves it
- `packages/core/src/model/project.ts:117` `eventZone(project, computerZone)` = `dateRuleZone(project, "protocol", computerZone)`, with a comment that names the owner's open decision 37. It is the one place that decides the zone.
- `packages/core/src/dates.ts` turns an instant into a day or a stamp. It holds `formatModified` (moved from naming.ts unchanged; naming re-exports it, and a test asserts it is the same function), `dayIn(at, tz)` at :25, `eventStamp(at, project, computerZone)` at :30 and `eventDay(...)` at :35. Every FR-807 place calls `eventStamp` or `eventDay`. No third formatter: `GovernanceSettings`' own `localToday` is gone.
- How each side gets `computerZone`, as the existing callers do. The engine side uses `core.tz` (in library code that only has a `Repo`, `repoTz(repo)`) and the project as held (`tx.state.project` or `repo.getProject`). The screens pass `undefined`, so `dateRuleZone` takes the browser's own zone (`Intl…resolvedOptions().timeZone`), which is the same computer.
- **Mutations of line 118 alone** (each run, then restored):
  - `return "UTC"` turns red: core dates (5 of 6), library fieldwork (2), review-held (2), date-zone (2), attach (5), link-capture (4), browser-capture-legal (2), UI Fieldwork (3).
  - `return computerZone ?? Intl…` (always the computer's zone) turns red: core (2), and in each of those 7 files the project-zone case (1).
  - In both mutations the FR-808 tests stay green, and that is deliberate. The capture card must read "today" in the zone the **policy engine** reads the protocol in, and the engine is out of scope. So it calls `dateRuleZone(…, "protocol", undefined)` directly (`GovernanceSettings.tsx:137`), not `eventZone`. If decision 37 changes `eventZone`, the card must still agree with the engine.

## What was built (file:line)
- `packages/library/src/repo/fieldwork.ts:456`: the sentence's day is `eventDay(tx.at, tx.state.project, core.tz)`. The stored `withdrawn.at` keeps its UTC text (tested).
- `packages/library/src/repo/review.ts:791`: the label date is `eventDay(tx.at, tx.state.project, core.tz)`.
- `packages/library/src/repo/sources.ts:395-397, :580`: `folderDate(draft, provenance, st.project, core.tz)` uses `eventDay(capturedAt, …)` when there is no issued date.
- `packages/library/src/import/attach.ts` `addedLabel(repo, projectId, kind)`: `eventStamp(repoClock(repo)(), repo.getProject(projectId), repoTz(repo))`. This replaces `new Date()` with the injected clock.
- `packages/library/src/capture/link-capture.ts:400`: `eventStamp(at, repo.getProject(projectId), repoTz(repo))`. `at` is still `new Date()`, as before: the brief named only attach's clock. `metadata.capturedAt` stays `at.toISOString()`.
- `packages/library/src/capture/browser-capture.ts:166`: `eventDay(at, repo.getProject(projectId), repoTz(repo))`. The evidence `at` is unchanged.
- `packages/ui/src/screens/GovernanceSettings.tsx`:
  - `protocolToday(projectZone)` at :137, used at :836.
  - `CaptureMethods` takes `projectZone`.
  - The parent holds `projectZone`, which `Retention` reports through `onZone` from the zone it already reads (`api.retention(...).timeZone`).
- `packages/ui/src/screens/Fieldwork.tsx:503`: `eventDay(c.withdrawn.at, { timeZone: projectZone ?? undefined }, undefined)`. `projectZone` comes from the consents' read, which is done at each load, so it is never stale.
- `apps/library-service/src/routes/fieldwork.ts:35`: `GET /projects/:id/consents` now returns `{ consents, complete, timeZone }` (`timeZone` is null when none is set). **This is a shape change: one field is added.** The other two reads are unchanged (tested). The UI type is at `packages/ui/src/api/governance.ts` (`consents`). I chose this over adding the zone to `/projects`, because the governance route's project list is not re-read after a zone change in the same window.

## Tests (each seen failing first)
Each mended place has four cases: Chicago at 2026-12-04T02:00Z reads 3 December; Auckland at 2026-12-03T19:00Z reads 4 December; Chicago with the project set to Pacific/Auckland reads the project's day; Chicago at the spring change 2027-03-14T07:59:57Z.
- `packages/core/src/dates.test.ts` (new, 6 tests): the four cases (stamp and day, string and Date input); a zone that names no zone counts as unset; and the formatter is naming's own. Failed first: the module was missing.
- `packages/library/src/repo/fieldwork.test.ts`: the `it.fails` test is now an ordinary test with the same title, plus three more. Before the mend, Chicago and Auckland failed ("…was withdrawn on 2026-12-04" and "…2026-12-03"). The Auckland-project and spring cases passed before the mend because their UTC day happens to be the right day. They are guards, and both mutations turn the project case red.
- `packages/library/src/repo/review-held.test.ts` (4 new): Chicago and Auckland failed first. The other two are guards, as above.
- `packages/library/src/repo/date-zone.test.ts` (4 new; source folder date): Chicago and Auckland failed first (`'2026-12-04 Smith - A capture…'`). The other two are guards.
- `packages/library/src/import/attach.test.ts` (4 new): all 4 failed first, because the label read the real clock. Also one autumn-change test (see check 2): it fails against the old UTC label (shown by restoring the old line temporarily) and passes now.
- `packages/library/src/capture/link-capture.test.ts` (4 new; Date faked with `vi.useFakeTimers({ toFake: ["Date"] })`): all 4 failed first.
- `packages/library/src/capture/browser-capture-legal.test.ts` (4 new; a stand-in `linkCapture` names an existing source): Chicago and Auckland failed first. The other two are guards.
- `packages/ui/src/screens/Fieldwork.test.tsx`: the `it.fails` test is now ordinary with the same title, plus four more (Auckland, Auckland project, spring, "Mars/Olympus" counts as unset). Chicago, Auckland and the unset-zone case failed first. The UI sets the zone the way the existing tests do (`process.env.TZ`, restored by `onTestFinished`).
- `packages/ui/src/screens/GovernanceSettings.test.tsx`: the `it.fails` test is now ordinary with the same title (the Auckland-project case), plus three more. Only the Auckland-project case failed first: the others read the computer's zone, as the old code did.
- `apps/library-service/src/fieldwork-governance.test.ts` (1 new): the consents' read says the zone (null, then "Pacific/Auckland"); the sessions read is unchanged. It failed first (toEqual without `timeZone`).
- Existing tests changed: only the three `it.fails` tests, turned into table tests with their original titles kept. None was loosened or skipped.

## The four checks of point 7
1. **Nothing parses a label, file name or folder name back into a date.** I searched product code for every date regex (`\d{4}-\d{2}-\d{2}`). The readers found are the backup and export temp names, destruction certificates, an amendment file, retention dates and Zotero dates. None reads "added …", "free copy …", "platform-metadata …", "page screenshot …", or a source folder's date. `addOriginalInTx` strips only `[id]` and ` (n)` from the folder name. The latest platform snapshot is chosen by `metadata.capturedAt`, the stored UTC instant (`profile-capture.ts:1132-1135`), not by name.
2. **Uniqueness.** Nothing relies on a label being unique or increasing. Originals: `withCollisionSuffix` in `addOriginalInTx` adds " (2)". Tested: at 01:30 CDT and again at 01:30 CST on 1 November 2026 in Chicago, the two files are named "… - pdf added 2026-11-01 0130.pdf" and "… 0130 (2).pdf". Source folders carry `[shortId]`, and the name is checked against the disk as before.
3. **A dry run and its real run agree.** No dry run predicts any of these days or names: the folder name and labels are made only inside the real change, and a withdrawal has no dry run. Each place calls the one function. `eventZone` delegates to `dateRuleZone(…, "protocol", …)`, the zone the bulk dry run already uses (`projectDateZone(repo, projectId, "protocol")`, `bulk/run.ts:3148`).
4. **A project zone that names no zone counts as unset.** `eventZone` goes through `dateRuleZone`, which uses `timeZoneName`. Tested in core (`Mars/Olympus`, `Etc/GMT+2`, empty) and on the Fieldwork screen (`Mars/Olympus` reads Chicago's day). The library cannot store such a zone through its API (`setTimeZone` refuses it), so there is no library test.

## The search (product code of core, shared, library, ui, library-service, cli, browser-extension)
Patterns: `.slice/substring/substr(0, 4|7|10|13|16|19)`, `split("T")`, `toISOString().slice|substring|split|replace`, `getUTC{Date,Day,Month,FullYear}`, and every `toISOString()` in ui/cli/extension/shared. Hits that are not times (ISBN, hashes, list caps, `issued.slice(0,4)` years) are left out of the table as not a time.

Classes: (a) a day a person reads; (b) a label or name a person reads; (c) a machine value; (d) a date rule already under `dateRuleZone`; (e) retention.

| file:line | value | class | result |
|---|---|---|---|
| ui/screens/Fieldwork.tsx:503 | "Withdrawn on <day>" | a | **mended** |
| library/repo/fieldwork.ts:456 | review sentence's day | a | **mended** |
| ui/screens/GovernanceSettings.tsx:137, :836 (was :133, :829) | capture card "today" | d | **mended** (FR-808: now in the engine's zone) |
| library/import/attach.ts addedLabel (was :207-209, :331) | "<kind> added …" + real clock | b | **mended** |
| library/capture/link-capture.ts:400 | "platform-metadata …" | b | **mended** |
| library/capture/browser-capture.ts:166 | "page screenshot/snapshot <day>" | b | **mended** |
| library/repo/review.ts:791 | "free/fetched/library copy <day>" | b | **mended** |
| library/repo/sources.ts:397 (was :394) | source folder date | b | **mended** |
| library/capture/profile-capture.ts:1172-1177 | edited post's "platform-metadata YYYY-MM-DD HHMM" (UTC, real clock) | b | left: over the line limit, **NEEDS A RULING** 1 |
| library/import/bulk/run.ts:2696 | "<kind> added …" for files added to an existing source by a bulk import (UTC from `tx.at`) | b | left: limit, **NEEDS A RULING** 1 |
| library/import/bulk/review.ts:192 | "<kind> added …" for files moved in a review merge (UTC from `tx.at`) | b | left: limit, **NEEDS A RULING** 1 |
| ui/screens/AuditLog.tsx:33 | "The audit log was found altered on <UTC day>" | a | left: the screen shows every event's time as raw UTC and does not know the project's zone. **NEEDS A RULING** 2 |
| cli/commands/maintenance.ts:41 | "the audit log was found altered on <UTC day>" (the `alteredAt` data field stays raw) | a | left: kept with the screen. **NEEDS A RULING** 2 |
| ui/components/FieldEvidencePopover.tsx:87 | "when" a field's evidence was read: the UTC day | a | left: the popover does not know the project's zone; this would need plumbing. **NEEDS A RULING** 3 |
| core/citation/csl-map.ts:287-290 (`dateParts(s.accessed, true)`, :387) | a citation's "accessed" date: the UTC day | a | left: the zone is not plumbed into citations, and the CSL/BibTeX output is parsed by other programs. **NEEDS A RULING** 4 |
| library/export/backup.ts:2299 → repo/restore.ts:710, :731 | "<name> (restored YYYY-MM-DD)": the **computer's** day, not the project's | b | left: it is already local, and the restored project's zone is known only after unpacking. Minor, **NEEDS A RULING** 5 |
| library/capture/snapshot.ts:147-149 | `issued` from a post's epoch timestamp: its UTC day | stored metadata | left: the post's own date in an unknown zone; a stored field. **NEEDS A RULING** 4 (one note) |
| core/verify/evidence.ts:221 | snapshot dates for the date check: UTC day | c (comparison; must match snapshot.ts) | left |
| library/capture/browser-capture.ts:107, :115, :183 | `issued` from the page's `postedAt` text, as written | stored metadata | left (not the clock) |
| library/import/device.ts:286 | title date from the camera's local stamp | — | left (the camera's own local time; the R22-K survey agrees) |
| library/import/calibre.ts:132 | `issued` from calibre's pubdate | stored metadata | left |
| library/import/zotero-common.ts:51 | parses Zotero's "YYYY-MM-DD HH:MM:SS" (UTC) | c | left |
| core/governance/engine.ts:164, :192 | date validation; a protocol instant's date | d | left (the engine) |
| library/retention.ts:1523 (moveDate) | old copy's move date in the retention zone | e | left |
| library/export/project-export.ts:524 | "lost on <dates>" in `lookupPolicyInfo` tz (= protocol rule via `dateRuleZone`) | d | left: already the project's/computer's zone. It does not go through `eventZone`, so it would not follow a change made for decision 37 (note to NEEDS A RULING 6) |
| library/repo/library-audit.ts:44, 54, 55, 126, 160 | "the same refusal already recorded today" (UTC-day de-duplication) | c | left (internal) |
| library/repo/changelog-store.ts:22 | month shard of the change log | c | left (storage key) |
| library/find/search.ts:133 | next 00:00 UTC allowance reset | c | left (by design, R231 b) |
| library/old-copies.ts:108; app-settings.ts:52, :244; registry.ts:69; import/watch.ts:3021; import/approved-folders.ts:104; import/watch-choices.ts:124; repo/attention.ts:565; repo/kept-warnings.ts:130; index/rebuild.ts:417 | compact UTC stamps in names of set-aside or corrupt files | c | left (machine names, no project; the rebuild warning names it `<time>`) |
| library/import/bulk/run.ts:3148 | the dry run's `now` instant | c | left |
| capture/profile-capture.ts:244 | validation of a typed YYYY-MM-DD | c | left |
| ui/screens/governanceModel.ts:288 | the protocol's own date text, sliced | d | left (as written; matches the engine's `datePart`) |
| ui/screens/governanceModel.ts:319 `nowUtc` | the instant an exception is written | c | left |
| ui/api/capture.ts:416, :420; ui/reader/useHighlightMaking.tsx:363; extension api.ts:163 | stored instants | c | left |
| cli/commands/zotero.ts:67, :146, :217, :298 | an instant passed to a zone-aware sentence | c | left |
| core/dates.ts:26, :36 | the new formatter's day | — | (the function itself) |

## NEEDS A RULING
1. **Three more labels of the same class, not mended because of the line limit:**
   - `capture/profile-capture.ts:1172-1177`: a post whose caption was edited gets "platform-metadata <UTC stamp>", using the real clock.
   - `import/bulk/run.ts:2696`: a bulk import that adds files to an existing source labels them "<kind> added <UTC stamp of tx.at>".
   - `import/bulk/review.ts:192`: a review merge labels moved originals the same way.

   Each is a one-line mend with the project and `core.tz` or `repoTz` at hand: `eventStamp(tx.at, …)`. The format is unchanged and no reader parses these labels. Recommendation: mend all three in a follow-up of about 10 lines, with 4-case tests each, as here.
2. **"The audit log was found altered on <day>"** (`ui/screens/AuditLog.tsx:33`, `cli/commands/maintenance.ts:41`) uses the UTC day.
   - The CLI holds the project and could use `eventDay(at, project, undefined)` in one line. The screen would need the project's zone from its audit read, as the consents' read now gives it.
   - The screen shows every other event's time as raw UTC, so mending this sentence alone would mix the two on one screen.
   - Options: (a) mend both, with the zone added to the audit read; (b) leave them and say "UTC"; (c) leave them as they are.

   Recommendation: (a), together with showing event times in the same zone.
3. **The field-evidence popover's "when"** (`FieldEvidencePopover.tsx:87`) is the UTC day of the evidence instant. The fix needs the project zone passed through SourceDetail and VerificationBadge, or a zone in the source read. Recommendation: mend it together with 2, in one pass over the screens that show stored instants.
4. **A citation's "accessed" date** (`core/citation/csl-map.ts:287-290`) uses the UTC day. Citation output is exported to and parsed by other programs, and the zone is not passed into citation formatting. I did not mend it, as the brief directs. A related point: a post's `issued` from its epoch timestamp (`capture/snapshot.ts:149`) is the UTC day. Whose day a post was published on is a question of its own (the poster's zone is unknown), and the value is a stored field. Recommendation: rule on "accessed" (the researcher's day, by `eventZone`) and leave the post's `issued` as UTC.
5. **"(restored YYYY-MM-DD)"** (`export/backup.ts:2299`) uses the computer's day, not the restored project's zone. That zone is known only after unpacking. This is minor. Recommendation: leave it.
6. **Places already zone-aware but outside `eventZone`.** `project-export.ts:524` ("lost on …") and the export, backup and certificate names read the zone through `dateRuleZone` or `formatModified(…, tz)` directly. They follow R160 today, but if decision 37 changes `eventZone` they will not follow. Say whether decision 37 covers them.
7. **API shape:** `GET /projects/:id/consents` gains `timeZone` (an additive field). Please confirm.

## Things the brief did not expect
- `import/common.ts:178` `itemProvenance` stamps `capturedAt` from the real clock (`new Date()`), not the repository's. So a source made by attach or import gets its folder date from the real clock (seen in a test: the folder read "2026-12-01" while the injected clock said 2027). That is a stored instant, so I left it. It probably deserves its own item.
- `link-capture.ts` and `browser-capture.ts` also read the real clock for their labels and evidence. Only attach's clock was in the brief, so I left these.

## Runs (foreground, one file at a time, `nice -n 10`)
17 files: core dates, model, naming; library fieldwork, review-held, review-held.linked, date-zone, attach, link-capture, browser-capture-legal, browser-capture-fallback, service-support; service fieldwork-governance; ui Fieldwork, GovernanceSettings, GovernanceSettings.certificates, GovernanceSettings.backup.
- Real clock: every file passed. 657 tests passed, 0 failed (6/27/119/36/71/6/6/81/71/6/1/31/29/41/99/21/6).
- `AO_CLOCK_AT=2026-12-04T02:00:00Z TZ=America/Chicago`: the same 17 files, 657 passed, 0 failed.
- `AO_CLOCK_AT=2026-12-03T19:00:00Z TZ=Pacific/Auckland`: 657 passed, 0 failed.
- `AO_CLOCK_AT=2027-03-14T07:59:57Z TZ=America/Chicago`: 657 passed, 0 failed.
- `node --test scripts/clock-shift.test.mjs`: `# pass 4 # fail 0`.
- Typecheck: `@ao/core`, `@ao/library`, `@ao/library-service`, `@ao/ui` each have 0 errors.

No CSS was touched. No log call was touched. Scratch files are in my session's own scratchpad (not a shared folder). Nothing was removed.

## Researcher-visible sentences
No sentence's words are new or changed: only the dates inside them move. The tested sentences are "Withdrawn on <day>", "Consent from participant … was withdrawn on <day>.", the "A renewed protocol approval: it expired on <day>, …" card line, and the file-name labels.

## Fix round

Implementer: fresh (did not build the batch). Branch `r23-d-dates`, from f8319a6, head **cb4e90a**. Not pushed. `git status --short` is empty. Product diff of the round (f8319a6..cb4e90a, tests left out): 58 insertions, 35 deletions (about 93 changed lines; point 5 alone about 38). No schema, no migration, no stored instant's text, no sentence's words, no policy engine, no retention, no `.github/`, no Vitest configuration touched.

| commit | point |
|---|---|
| 399660d | 1: the capture card's zone comes with the rules (review I1) |
| 6f87836 | 2: three more labels through `eventStamp` |
| f06733a | 3: the repository's clock in link capture, browser capture and `itemProvenance` |
| e1edf1b | 4: a year below 1000 keeps four digits (review M2) |
| cb4e90a | 5: the field-evidence popover's day |

### 1. The capture card's zone comes with the rules (review I1)
- `apps/library-service/src/routes/governance.ts:169`: `GET /projects/:id/governance` also returns `timeZone` (the project's; `null` when none is set), as the retention and consents answers do. **Additive shape change.** The PUT answer is unchanged.
- `packages/ui/src/screens/GovernanceSettings.tsx:189`: the screen sets `projectZone` from the same answer its rules (`saved`, then `cfg`) come from; an answer without the field (an older service, a stand-in) counts as none set.
- `GovernanceSettings.tsx:1331`: the Retention part tells the parent only when IT SAVES a zone (`onZone?.(r.timeZone)`), so a zone changed on this screen is followed at once. Its read no longer feeds the card: the effect that passed every Retention read up is removed, so a Retention read that never answers or fails changes nothing on the card.
- Types: `packages/ui/src/api/governance.ts` `GovernanceFile.timeZone?: string | null`; the comment of `packages/shared/src/api/governance.ts:7` names the field (`GovernanceReadability` itself is shared with the PUT answer and is unchanged).
- Other readers of the answer, checked: the command line does not read this route (it works on the library directly); `api/capture.ts:610`, `api/import.ts:364`, `api/library.ts:416` read only `yaml` (+ readability); the MSW stand-ins (`test/service.ts:266`, `captureService.ts:164`, `importService.ts:178`, the GovernanceSettings test's `serve`) leave the field out, which reads as none set; e2e has no stand-in of this route (it reads the real service, `yaml` only). No shared type had to change.
- Tests, each seen failing first:
  - `apps/library-service/src/fieldwork-governance.test.ts` "FR-808: the rules' read says the project's time zone…": null, then Pacific/Auckland; the rest of the answer is unchanged, key for key. Failed first (`timeZone` undefined).
  - `packages/ui/src/screens/GovernanceSettings.test.tsx`, describe "FR-710, FR-808": the reviewer's two probes as tests, "I1: the card reads the zone that came with the rules when the Retention part's read never answers" and "… answers 500" (Chicago computer at 2026-12-04T02:00Z, project Pacific/Auckland in the rules' answer, `expires: "2026-12-03"`): the card says "A renewed protocol approval: it expired on 2026-12-03, …" and never "Nothing else under these rules.". Both failed first. The held-back answer is released by `onTestFinished`.
  - "I1: a zone saved in the Retention part changes the card at once": rules' answer with no zone, Chicago at 02:00Z: not expired; Pacific/Auckland typed and saved in the Retention part: the card says expired. It passed before the mend (the old code followed every Retention read); it is the guard that the save still reaches the card.
  - **Existing tests changed:** the four table tests of that describe now carry the zone in the rules' answer (`serveZoned`; left out when none, as a stand-in does), and the Retention stand-in still says the same zone. Nothing loosened; titles kept.
- **What the card shows while the rules are not yet read:** it is not drawn. Until the rules' read answers, `saved` is null and the screen shows only "Loading the project's rules…" (`GovernanceSettings.tsx:343-351`); the route keys the screen by project, so no earlier project's rules are shown. **But** once rules are read and cannot be parsed (`cfg` null: a YAML error in the file, or while the raw editor holds unparseable text), `needs` is `[]` (`:836`) and the card says "Nothing else under these rules." (`:867`) with no rules to judge by. That is older than this batch: under NEEDS A RULING (F1), not mended.

### 2. Three more labels through `eventStamp`
- `packages/library/src/capture/profile-capture.ts:1178`: an edited post's "platform-metadata YYYY-MM-DD HHMM" is `eventStamp(at, repo.getProject(projectId), repoTz(repo))`. The stored `metadata.capturedAt` is the same `at`, unchanged in text.
- `packages/library/src/import/bulk/run.ts:2698`: "<kind> added …" for files a bulk import's merge adds is `eventStamp(ops.tx.at, ops.tx.state.project, repoTz(this.repo))`.
- `packages/library/src/import/bulk/review.ts:192`: the same for originals a review merge moves: `eventStamp(tx.at, tx.state.project, repoTz(repo))`.
- Format unchanged. Tests (four cases each, as the batch's: Chicago 02:00Z → 3 December; Auckland 19:00Z → 4 December; Chicago computer with the project in Pacific/Auckland → the project's day; Chicago spring change 07:59:57Z → `0159`):
  - `capture/profile-capture.test.ts` "FR-807: … labels an edited post's snapshot …" (4): all 4 failed first (received "… platform-metadata 2026-12-04 0200.json").
  - `import/bulk/bulk.test.ts` describe "FR-807: the label of an original added by a merge": "a bulk import's merge, …" (4) and "a review merge, …" (4): all 8 failed first (received "… pdf added 2026-12-04 0200.pdf"). The repository is opened with an injected clock and zone.
- Mutation of `eventZone` alone (`project.ts:118`, then restored): `return "UTC"` turns red profile-capture 4, bulk 8; "always the computer's zone" turns red the project-zone case of each (profile-capture 1, bulk 2).

### 3. The clock
- `capture/link-capture.ts:399` (a refresh) and `:552` (a capture): `repoClock(repo)()` in place of `new Date()`. In a refresh, `metadata.capturedAt` and the label's stamp come from that one reading; in a capture, the provenance's `capturedAt`, the evidence's `at` and the snapshot's `metadata.capturedAt` do.
- `capture/browser-capture.ts:157`: `repoClock(repo)().toISOString()`: one reading for the evidence, the provenance's `capturedAt` and the "page screenshot/snapshot <day>" labels.
- `import/common.ts:172-180` `itemProvenance(r, o, now: Date)`: the capture instant (and with it a new source's folder date, `sources.ts` `folderDate`) comes from the caller's reading. Two callers only, so the signature changed: `import/attach.ts:391` passes `repoClock(repo)()`, `import/bulk/run.ts:1984` passes `repoClock(this.repo)()`.
- Tests, each failed first (received the real clock's 2026-12-02…):
  - `import/attach.test.ts` "FR-807: a new source's capture instant and its folder's date come from the repository's clock (one reading), not the real one".
  - `import/bulk/bulk.test.ts` "a source a bulk import makes takes its capture instant from the repository's clock, not the real one".
  - `capture/link-capture.test.ts` "FR-807: a capture and a refreshed snapshot take their instant and their label from the repository's clock, one reading each" (refresh at 03:15Z: `capturedAt` 03:15Z and the label "2026-12-03 2115", Chicago).
  - `capture/browser-capture-legal.test.ts` "the page's label day and the stored instants come from the repository's clock, not the real one".
- **Left, and why:** the label of an original and the change's own instant (`tx.at`, which becomes `modifiedAt` and the audit time) are still two readings in `attach.ts` (`addedLabel`, `:211`), `link-capture.ts` `refresh` and `browser-capture.ts`, as in the base: the label is a string handed to `addOriginalAsset`/`addCapturedOriginal` before the change begins, and taking it from `tx.at` would mean changing `OriginalAssetInput` (a label computed inside the change), which many callers use. The asset's own `metadata.capturedAt` and its label do share one reading. Also left: `profile-capture.ts:1172` still reads the real clock (`new Date()`), not named in point 3; it is a one-line follow-up (`repoClock(repo)()`), and its label and stored instant already share that one reading.

### 4. A year below 1000 (review M2)
- `packages/core/src/dates.ts:21`: the year is `padStart(4, "0")`. `core/src/dates.test.ts` "review M2: a year below 1000 is written with four digits…": `formatModified(0999-01-01T00:00Z, "UTC")` is "0999-01-01 0000", `eventDay` "0999-01-01", year 42 "0042-06-30 1234". Failed first ("999-01-01 0000").

### 5. The field-evidence popover's day — mended
The project's zone reaches it by one added field on an answer its screens already read (the source record), with no new request: about 38 product lines with the passing down.
- `apps/library-service/src/routes/sources.ts:227`: the route's `record(sf, projectId)` adds `timeZone` (the project's; null when none) to `GET /projects/:id/sources/:sid`, `PATCH …/sources/:sid`, `PATCH …/fields` and `POST …/recheck` (the screens read the last three in its place after a change). **Additive shape change**; the exported `sourceRecord` is unchanged.
- `packages/shared/src/api/sources.ts:76`: `SourceRecordExtras.timeZone?: string | null`.
- `packages/ui/src/components/FieldEvidencePopover.tsx:90-91`: `whenText(at, timeZone)` is `eventDay(at, { timeZone }, undefined)` (the screens pass `undefined` for the computer's zone, as the batch's Fieldwork does); prop `timeZone` at `:126`, used at `:224`. `VerificationBadge.tsx` `FieldCheck` passes it through (`:87`, `:126`). `SourceDetail.tsx:522` passes `file?.timeZone`; `import/ReviewQueue.tsx:1491` passes the source answer's `timeZone`.
- Tests, each failed first unless said:
  - `apps/library-service/src/records.test.ts` "FR-807: the source record says the project's time zone (null: none)…": null, then Pacific/Auckland on GET, both PATCHes and recheck. Failed first (undefined). (The file's `call` helper now also allows "PUT".)
  - `packages/ui/src/screens/SourceDetail.test.tsx` describe "FR-807: the day a field's evidence was recorded" (5): the four cases plus "a Chicago computer at 06:00 on 3 December, the project set to Pacific/Auckland" (2026-12-03T12:00Z: the project's day, 4 December, differs from UTC's and the computer's, so it proves the zone travels from the record). Chicago, Auckland and the 12:00Z case failed first; the Auckland-project-at-02:00Z and spring cases are guards (the UTC day happens to be right), as in the batch.
  - `packages/ui/src/screens/import/ProjectReviewQueue.test.tsx` "FR-807: … a Chicago computer at 06:00 on 3 December, the project set to Pacific/Auckland": the queue's popover says "recorded 2026-12-04". Failed first.
- Mutation of `eventZone` alone: "UTC" turns red SourceDetail 3 and ProjectReviewQueue 1; "always the computer's" turns red SourceDetail 2 and ProjectReviewQueue 1.

### Correction to the search table (review M1)
The row `ui/screens/governanceModel.ts:288` should read: "the protocol's own date text, sliced | d | left: matches the engine only for a plain date (`YYYY-MM-DD`). For a date written as an instant with an offset (`2026-12-03T22:00:00-06:00`) the card slices the text while the engine takes the UTC day of the instant (`core/governance/engine.ts:188-193`), so they can disagree: the same card-against-engine class as FR-808, pre-existing, not mended (NEEDS A RULING F2)." (Appended here rather than edited in place, as this round only appends to the report.)

Rows that change with this round: `capture/profile-capture.ts:1178`, `import/bulk/run.ts:2698`, `import/bulk/review.ts:192` (b) and `components/FieldEvidencePopover.tsx:91` (a) are now **mended**; NEEDS A RULING 1 and 3 of the batch are closed.

### NEEDS A RULING
- **F1. The capture card with rules that cannot be parsed** says "Nothing else under these rules." (`GovernanceSettings.tsx:836`, `:867`; `cfg` null), though the engine refuses everything under unreadable rules. Older than this batch. Options: (a) when `cfg` is null, show no conclusion (e.g. no list and no "Nothing else" line, the readability notice above already says the rules cannot be read); (b) leave it. Recommendation: (a), a few lines with a test.
- **F2. Protocol dates written as instants** (review M1, above): the card and the engine can read a different day. Options: read the card's date with the engine's own `datePart`; or leave it. Recommendation: use the engine's function, as a small item of its own.
- **F3. Two clock readings per change** (point 3, "Left"): the label of an added original and the change's `tx.at` are separate readings in attach, link refresh and browser capture. Mending it needs the label made inside the change (a change to `OriginalAssetInput` and its callers). Recommendation: leave it; the minute or day can differ only if the two readings straddle a boundary.
- **F4. API shapes:** `GET /projects/:id/governance` gains `timeZone`; the source record (GET, PATCH, fields PATCH, recheck) gains `timeZone`. Both additive. Please confirm.
- The batch's NEEDS A RULING 2, 4, 5, 6 and 7 are untouched by this round (point 6).

### Runs (foreground, one file at a time, `nice -n 10`)
Real clock:
- the batch's 17 files: core dates 7, model 27, naming 119; library fieldwork 36, review-held 71, review-held.linked 6, date-zone 6, attach 82, link-capture 72, browser-capture-legal 7, browser-capture-fallback 1, service-support 31; service fieldwork-governance 30; ui Fieldwork 41, GovernanceSettings 102, GovernanceSettings.certificates 21, GovernanceSettings.backup 6. All passed, 0 failed.
- further files touched or whose product file was touched: library profile-capture 70, bulk/bulk 136, attach-asked-to-wait 12, look-again 37, refman 148; service records 10, review-queue 23, server 169 (+1 skipped, as before); ui SourceDetail 52, ProjectReviewQueue 27, VerificationBadge 39, ReviewQueue 130, dialogs.r145 42, governance.firstReads 37. All passed, 0 failed.
- `AO_CLOCK_AT=2026-12-04T02:00:00Z TZ=America/Chicago` (scripts/clock-shift.mjs), the 11 test files touched: core dates 7; service fieldwork-governance 30, records 10; library attach 82, link-capture 72, browser-capture-legal 7, profile-capture 70, bulk 136; ui GovernanceSettings 102, SourceDetail 52, ProjectReviewQueue 27. All passed.
- `AO_CLOCK_AT=2026-12-03T19:00:00Z TZ=Pacific/Auckland`, the same 11 files: the same counts, all passed.
- Typecheck: `@ao/core`, `@ao/shared`, `@ao/library`, `@ao/library-service`, `@ao/ui`, `@ao/cli`: 0 errors each. `pnpm --filter @ao/ui build`: built.
- No failure under load was seen. No CSS and no log call touched. My scratch script is in my session's own scratchpad, not a shared folder; nothing was removed.

### Researcher-visible sentences
None new or changed: only the dates inside existing labels and "recorded <day>" move.
