# Round 21, batch D — report (bulk import and Zotero import)

Worktree `.claude/worktrees/kg-3b`, branch `r21-d-bulk`, on 7a7125e. Ten commits, one per item, head **439554c**. Not pushed. `git status --short` is empty.

| Item | Commit |
|---|---|
| FR-654 M1 | e5163f7 |
| FR-654 M2 | 8cba389 |
| FR-654 M4 | 84cf727 |
| FR-654 M3 | 11eb19e |
| FR-658 | f46e3eb |
| FR-660 | e77eea0 |
| FR-693 | d648908 |
| FR-701 (ii) | abb6c10 |
| FR-701 (iii) | cbde019 |
| FR-701 (iv) | 439554c |

## Per item

### FR-654 M1: the ZIP case-fold guard
- **Found:** `extract/zip.ts` folded whole entry paths only. On a case-insensitive disk, a file `notes` and an entry `Notes/a.pdf` are one name. The second write then fails, and the outer catch refused the whole archive.
- **Built:** `zip.ts:266-284`. Each entry's folder prefixes are folded into a second set (`folders`). An entry is refused as `DUPLICATE_NAME_REASON` (only that entry, the later one) in three cases:
  - its folded path is already a file or a folder;
  - one of its prefixes is already a file.

  Folders that differ only in case from each other merge, as they would on a Mac.
- **Tests:** `zip.test.ts`, describe "names that are one on a case-insensitive disk (FR-654 M1)", 5 tests:
  - file then folder;
  - folder then file;
  - a deeper prefix;
  - folders that differ only in case are not refused;
  - two files of one name are refused as before.

  The first three failed first. The last two pass both before and after, as guards.

### FR-654 M2: a free-room check before unpacking
- **Found:** `extractArchive` has a `beforeWrite(declaredTotal)` hook, used by the restore. The bulk import's own free-room check is `roomFor` (`run.ts`, R413 b). It compares the free room with the files' size plus `fileMargin()` (200 MB), throws `NoRoomError` (code ENOSPC), and the batch stops with `DISK_FULL_NOTE`.
- **Built:** `scan.ts:309-315`. `zipItems` passes `beforeWrite`. When `freeRoom(work folder) < declared + fileMargin()`, it throws `NoRoomError` before anything is written. R436 a then applies: the scan ends, the batch stops with the existing sentence, it is resumable, and nothing is failed.
  - A dry run gets the service's existing DISK_FULL answer ("The disk is full. Free some space and try again.").
  - I chose `fileMargin()` over `ctx.reserveBytes`: see "Anything unexpected" below.
- **Test:** `disk-full.test.ts`, "FR-654 M2: an archive whose entries need more room than is free…". The free room is set above any one PDF but below all three, so the per-item check alone would pass. It asserts:
  - the batch stopped with the sentence;
  - nothing had been unpacked whenever the free room was asked;
  - nothing is left in `.tmp`;
  - a resume with room imports the three files once.

  Failed first ("finished" instead of "failed").

### FR-654 M4: `within` and a folder named `..data`
- **Found:** `outside.ts` has a local `within` that tested `rel.startsWith("..")`. Its only caller is `OutsidePolicy.check` (`outside.ts:71` before the change). `check`'s callers are `run.ts` (prepareFiles about :1717, revalidate about :2069, dry run about :3229). Each uses `.ok` only to decide whether a file may be attached.
- **Built:** `outside.ts:29-30`. The function is now `p === folder || within(folder, p)` from `fs/inside-library.ts` (R233 M2's form: only `..` or `../…` is outside).
- **Proof no caller relied on the old answer:** the only change is for names that begin with `..` but are not `..` itself. Those were refused before and are attached now. `..`, `../x`, siblings and absolute paths answer as before (tested).
- **Test:** new file `outside.test.ts`, 2 tests. The test for `..data`, `...` and `..c.pdf` failed first. The other (the folder itself, a file in it, a sibling `Papers2`) guards.

### FR-654 M3: a resumed batch retries its failed items
- **Found:** resume is offered:
  - the service resumes any batch that is not finished or undone (paused, cancelled, failed, interrupted);
  - the screen's "Resume" shows for a batch that is paused or interrupted (`StepRun`).

  So a batch with failed items can be resumed. `Run` passed by every key with any journal line.
- **Built:** `run.ts:839-843, 919, 1133-1142, 1180`.
  - A `retry` set holds the keys whose newest line is `failed` and carries no `sourceId`.
  - `passes(key)` replaces `latest.has(key)` in the adapter's `skip` and in the loop.
  - A retried key leaves the set when it is taken up, so it is tried once in that run.
  - The resume guard (a source of this batch found without its line) also applies to a retried key: if a source exists, the key is counted as created and not imported again.
  - Dedupe runs as for any item.
- **Tests:** `bulk.test.ts`, "a resumed batch tries its failed items again (FR-654 M3)", 2 tests:
  - the item comes in on the resume; A and C keep their single line; three distinct sources; the report has no failures. Failed first ("expected 1 to be 0").
  - an item that fails again keeps its new reason in the report. Failed first.
- **Limit:** a pause and resume inside one run (the same `Run`) goes on forward and does not re-scan. Failed items of that run are retried at the next `resumeBatch`.

### FR-658: the "Titles were not looked up online…" note
- **Found:** the sentence lived once, in `run.ts` (`TITLES_WITHHELD_NOTE`), with its condition inline.
- **Built:**
  - The sentence and its condition moved to `lookup/context.ts:131-145` as `TITLES_WITHHELD_NOTE` and `titlesWithheld(ctx)`. The condition is unchanged: rules read, title search withheld, OpenAlex allowed. Both are exported from `lookup/index.ts`.
  - The run uses both.
  - The dry run (`run.ts:3295`) adds the note to `summary.notes` under the same condition. `StepScan` already renders the notes.
  - Attach (`attach.ts:428-430`) gives a stored document's outcome `note: TITLES_WITHHELD_NOTE` under the same condition. This applies to "created" and "needs-review", not "duplicate" or "attached onto a source". `Library.tsx` already shows `o.note`.
  - A recording, video or image never gets the note (see NEEDS A RULING 2).
- **Tests:**
  - `bulk.test.ts` R379 describe: the dry run in a default project has the note (failed first). No note where titles are searched, nor where no look-up service is allowed (guard).
  - `attach.test.ts` R379 describe: a dropped PDF in a default project has the note (failed first). No note where the title was searched (one search made), with no look-up service, or for a dropped `.m4a` (guard).

### FR-660: the look-up context is rebuilt when the rules change
- **Found:** no value is named "fingerprint". The rules' fingerprint the engine already has is governance.yaml's SHA-256: `Repo.getGovernance(projectId).sha256`, the `baseSha256` of an edit.
- **Built:** `run.ts:1035-1062`.
  - `buildLookup()` reads the SHA first, then builds the context with the lock stop, and adds the FR-658 note when it applies.
  - `currentLookup()`, called before each item's look-ups in `importItem`, rebuilds when the SHA differs or the rules cannot be read (fail closed).
  - The start of the run now uses `buildLookup()`. `this.lockStop` is set a few lines earlier, before the context is built.
- **Test:** `bulk.test.ts`, "FR-660: rules changed to 'holds identifiable data' between two items…". An adapter yields item 1, then changes the rules through `repo.setGovernance`, then yields item 2. Only item 1's search is made, and the report carries the FR-658 note. Failed first (two searches).

### FR-693: a Zotero Web import says that it is reading the list
- **Built:**
  - `ScanContext.listing?(read)` (`scan.ts:174-179`).
  - Zotero Web calls it with 0 as the item listing begins, then with the entries read after each page. This is done in `fullTree` and `changedTree` (`zotero-web.ts:763-775, 1012-1025`).
  - The engine (`run.ts:1147-1151`) sends `{ done: 0, listing: n }` (`BatchProgress.listing`, `run.ts:446-450`). It does so only for a batch that is not a resume (R433: a resume's events never go below what its journal holds), and only until the total or the first item.
  - The service (`state.ts:1373-1375`, the bulk import's own line in `followBatch`) passes `listing` in `import.progress`.
  - The UI type `ImportProgressEvent.listing` was added. `StepRun.tsx:47, 114, 185-192`: any event without `listing` clears it.
- **Tests (each failed first):**
  - `zotero-web.test.ts`: 150 entries over 2 pages tell `listing 0, 100, 150`, then `total 150`.
  - `bulk.test.ts` FR-A21 describe: a synthetic adapter with a handshake shows the events `{done:0, listing:0|100|140}`, and that no later event carries `listing`.
  - `zotero-web-resume.test.ts` (service): the batch's events during the listing carry `listing` with `done 0` and no total, before the event with `total 150`.
  - `ImportWizard.test.tsx` (screen): the line changes from "Starting…" to "Reading the list…", then "… 1,200 entries so far", then "… 1 entry so far", then "0 of 3,412 items".
- **Limit:** a resumed Web batch still says "Starting…" while it reads the list (see above).

### FR-701 (ii): one `failureGroups`
- **Built:** `packages/shared/src/api/import-report.ts`, exported from the shared API index, as `failureGroups(failures: readonly ImportFailure[])` with the same body. Both copies were removed. `report.ts` and `StepReport.tsx` import it from `@ao/shared`.
- **Test:** `packages/shared/src/api/import-report.test.ts` failed first (not a function). Both sides' existing tests are untouched and pass: `StepReport.test.tsx` 25, `failure-cause.test.ts` 5, `bulk.test.ts`.

### FR-701 (iii): `unsavedStops` goes with every way out
- **Found:**
  - A later run of the batch cleared the entry (`run.ts` at the run's start).
  - The cancel of a saved batch already cleared it (`cancelSavedBatch`).
  - An undo, a lock and a close did not. After an undo, the undone batch's report still said "The import stopped because…".
  - FR-781's joins: the lock is the project's lock stop (`rememberScan` listens to it), and the close is `forgetLibraryScans(lib.id)`, which the service calls at close (`state.ts:1631`).
- **Built:**
  - `batch.ts:26-55`: the entries are now `{ note, projectId, libraryId }`.
  - `rememberUnsavedStop(…, lockStop)` keeps nothing for a project that is already locked, and drops a project's notes at its lock. `forgetUnsavedStops(pred)` drops entries by project or library.
  - `run.ts:1290-1293` records through it, and not once the library is closed (as `rememberScan`).
  - `undo.ts:339-340` deletes the entry after the record is saved.
  - `space.ts:175-179`: `forgetLibraryScans` also drops the library's notes, so the service's close line needs no change.
  - `report.ts` reads `.note`.
- **Tests:** `disk-full.test.ts`, "the stop note kept in memory goes with … (FR-701 iii)", 4 tests:
  - undone, locked (encrypted project, lock then unlock) and closed (`forgetLibraryScans`, with another library's id first, which keeps it) each failed first;
  - cancelled passed already and is kept as a guard.

### FR-701 (iv): a Zotero Web import with too little room stops the batch
- **Built:**
  - In `zotero-web.ts:555`, too little room before a download (free < 64 MB) throws `NoRoomError` instead of the file note `noSpace`.
  - So do the check against the stated length (`:603-606`) and a full disk while the file is written (`:629`).
  - The scan's item loop rethrows a full disk (`:1280-1282`). The engine then stops the batch with `DISK_FULL_NOTE`, resumable (R436 a), and the item in hand is not yielded, so nothing of it is stored.
  - `ZOTERO_WEB_FILE_NOTES.noSpace` is kept for the lines of earlier runs (`HOLDS_SINCE`, the sync's retry set).
- **Found and mended (needed for the item, see below):** `Run` removed its work folder before the end-path store of the group in hand. A Zotero Web item queued before the stop was then stored WITHOUT its downloaded file, with the note "attached file changed during import". The test showed exactly this ("Three", 0 assets).
  - `run.ts:1265, 1273-1281` now removes the work folder after that store: in the paused/suspended path before it returns, and otherwise in a `finally` right after the end flush.
- **Tests:**
  - `bulk.test.ts` Zotero Web describe, "FR-701 (iv)…": too little room only for the second item's attachment folder. The batch is "failed" with 0 failed items and the sentence. No "Two" source exists, every stored source holds its file, and no request was made for Two's file. A resume brings in all three, each with its file. Failed first ("finished"; then, once the throw was in place, "Three" with 0 assets).
  - The adapter test is changed (see below).

## Researcher-visible sentences, new or changed
- New (FR-693), on the import's run screen:
  - "Reading the list…"
  - "Reading the list… 1,200 entries so far"
  - "Reading the list… 1 entry so far"
- Not new, newly shown in more places (FR-658): "Titles were not looked up online, because this project holds identifiable data. Look-ups by identifier (DOI, ISBN) are not affected." It now also appears:
  - on a dropped document's outcome line, in parentheses;
  - in the dry run's notes.
- Not new, newly reached:
  - "The import stopped because the disk is full. Free some space, then resume the import." now follows too little room before an archive is unpacked (M2) and in a Zotero Web import (FR-701 iv).
  - "attached file was not downloaded: not enough free disk space" is no longer given.

## Existing tests changed
- `packages/library/src/import/zotero-web.test.ts`, "checks free space before each download". It is renamed "…: too little ends the scan as a full disk (FR-701 iv), nothing asked for". It asserted the old behaviour (a `noSpace` file note and `downloadsFailed 1`). It now asserts that the scan ends with a full-disk error, nothing is yielded and no file is requested. FR-701 (iv) changes exactly this behaviour.
- No other existing test was changed. Imports were added to `bulk.test.ts`, `disk-full.test.ts` and `zotero-web.test.ts`, and new tests were appended.

## NEEDS A RULING
1. **FR-693, the words.** I propose "Reading the list…" and "Reading the list… 1,200 entries so far".
   - "Entries", not "items": the listing holds attachments, notes and the bin too (R423), and the count is not the item count.
   - The screen line is source-neutral, but only Zotero Web tells it.
   - Options: (a) as built; (b) "Reading the list from Zotero…", which would need the source kind passed to `StepRun`; (c) also show Zotero's Total-Results as "1,200 of 3,412 entries". Recommendation: (a).
2. **FR-658: no note for a dropped recording, video or image.** Such a file is never searched by title whatever the rules (R379 i). The sentence's reason ("because this project holds identifiable data") would be untrue for it, and its `note` slot can already hold LOCATION_REASON. The bulk report's batch-level note is unchanged: it does not look at kinds.
   - Options: (a) as built; (b) the note on every dropped file under the context condition. Recommendation: (a).
3. **FR-654 M3: an archive retried on resume.** A failed archive line (key `a.zip`, "could not be read") is retried. When its files now come in (keys `a.zip!/…`), the `a.zip` line stays "failed", and the report still lists the archive as failed.
   - Options: (a) leave it; (b) when entries of a retried archive come in, drop its failed line from the report's failures, which needs a superseding line or a report rule. Recommendation: (b), as a small follow-up.
4. **FR-693 on a resumed batch.** It says "Starting…" while it reads the list. Sending `listing` there would carry `done: 0` below what the journal holds, which R433 forbids.
   - Options: (a) as built; (b) send `listing` without touching the shown count, which needs a field the screen reads apart from `done`. Recommendation: (a) for now.

## Anything unexpected
- **The work folder was removed before the end-path store (pre-existing).** This affected any run whose scan stopped it with Zotero Web items queued, including a cancel that interrupts a download. Mended in 439554c because FR-701 (iv) cannot hold without it. The same order applied before to the R721 cancel path. Tests: `bulk-abandon.test.ts` 50 and `cancel-saved.test.ts` 4 pass.
- **M2's margin.** `ctx.reserveBytes`, which the Zotero database copy uses, holds the whole batch's files and margin as a dry run measured them at the start. An archive late in a long batch would then be refused although it fits. `fileMargin()` (the per-item rule, R413 b) does not have this fault.
- **M1:** explicit directory entries (`name/`) are still skipped and never created, as before. Only folders implied by file entries count.

## Runs (last summary line of each; single files, `nice -n 10`)
Library:
- `extract/zip.test.ts` 6 passed
- `extract/extract.test.ts` 43 passed, 2 skipped
- `import/bulk/bulk.test.ts` 110 passed
- `bulk-abandon` 50
- `disk-full` 19
- `cancel-saved` 4
- `bulk-closing` 2
- `bulk-asked-to-wait` 1
- `space` 18
- `failure-cause` 5
- `zotero-conflict` 41
- `zotero-gone` 26
- `annotations-plan` 9
- `outside` 2
- `fs/source-wait` 15
- `repo/source-wait-stop` 9
- `zotero-web` 96
- `zotero-sync` 78
- `attach` 71
- `attach-asked-to-wait` 12
- `attach-closing` 5
- `attach-abandon` 22
- `in-library` 32
- `look-again` 37
- `watch` 144
- `repo/watch-register` 30
- `export/backup` 23
- `lookup/lookup` 39

`bulk.scale.test.ts` is excluded by the package's vitest configuration and was not run.

Service:
- `zotero-web-resume` 3
- `server` 166 passed, 1 skipped
- `import-disk-full-answer` 3
- `lock-clears-import-memory` 15
- `event-errors` 12
- `lock-during-zotero` 15
- `source-wait` 16
- `attach-asked-to-wait` 1
- `lock-during-lookups` 8
- `close-during-attach` 14
- `records` 9
- `zotero-sync-routes` 43

UI:
- `ImportWizard` 58
- `ImportWizard.firstReads` 20
- `StepReport` 25

Shared:
- `import-report` 1
- `shared` 15

Typechecks are clean for `@ao/library`, `@ao/shared`, `@ao/ui`, `@ao/library-service` and `@ao/cli`. No CSS was touched.

No permission refusals. No scratch files left: the copies I made in my own scratchpad were removed by name.

## Fix round (R781)

A new implementer took over from 439554c. There are seven commits, one per point. The head is **b0e511c**. Nothing was pushed, `git status --short` is empty, and no permission check refused anything. The two scratch copies (one of `StepReport.tsx`, used for a mutation) went into my own scratchpad and were removed by name. The other mutations were restored with `git checkout --`.

| Point | Commit |
|---|---|
| Minor 1 | 1720697 |
| Minor 2 | 2c131e6 |
| Minor 3 | e849cd1 |
| Minor 4 | baa6207 |
| Minor 5 | bc9cbad |
| Resume for a failed batch | 1b6caab |
| Minor 7 | b0e511c |

### Minor 1: the work-folder mend on the R721 cancel path
- **Test:** `bulk.test.ts:2061`, "R721: a cancel that lands inside a file's download stores the group in hand WITH its files…". `freeSpace` cancels when it is asked for One's attachment folder (the last one, since items come newest first). The test asserts that the batch is `cancelled` and that Three and Two are stored with 1 asset each.
- **Proof:** I put the old ordering back (`cleanup()` returned to the end of the scan's `finally`, and removed from the suspend path and from the `finally` after the end flush). The test then failed: "expected +0 to be 1". Restored.

### Minor 2: FR-701 (iv), two stop paths pinned and the unpack mended
- **Mend:** `zotero-web.ts:660-661`. In the unpack's catch, `if (isDiskFull(err)) throw err;`.
- **Test seams:** `zotero-web.test.ts:36-70` adds `vi.mock("node:fs")` and `vi.mock("../extract/zip.js")`. These make the next `createWriteStream` or `extractArchive` fail with ENOSPC when a switch is set. Both switches are reset after each test.
- **Tests:** in `zotero-web.test.ts:641`, describe "the other ways too little room stops the scan as a full disk (FR-701 iv)":
  - `:676`: the stated length is above free − 64 MB (free = margin + 10). The scan ends as a full disk, nothing is yielded, the storage file was asked for once, and no PDF is left.
  - `:686`: a write fault with ENOSPC. The scan ends as a full disk, nothing is yielded, and no PDF is left.
  - `:696`: a compressed file whose unpacking fails with ENOSPC. The scan ends as a full disk, and the item is not yielded. **Failed first:** "expected false to be true", because the item was yielded with a "failed" note.
- **Mutation for the first two:** I put both back to the old note (`return note(noSpace)` at :608, and the write path's `isDiskFull` rethrow removed). Both tests failed, then were restored.
- **Found, not mended (see NEEDS A RULING 5):** the real `extractArchive` never lets an ENOSPC through:
  - `extract/zip.ts:314-319` turns any write error into `UnsafeFileError("zip-invalid")`;
  - the outer catch at `:329` does the same.

  So in production, this mend and the bulk ZIP path's R436 a check (`scan.ts:337`) see a full disk only through the test seam. The existing R436 a test in `disk-full.test.ts` mocks `extractArchive` the same way.

### Minor 3: M2's margin pinned
- **Test:** `disk-full.test.ts:526`, "FR-654 M2: the margin counts…". `fileMargin` is 1,000,000 and free = declared + margin − 1. That is at least the declared size, and enough for any one PDF plus the margin. The test asserts:
  - the batch stopped with the sentence;
  - nothing was unpacked whenever the free room was asked;
  - no journal line;
  - no source.
- **Mutation:** with `+ fileMargin()` removed from `scan.ts:313`, the test fails ("finished" instead of "failed"). Restored.

### Minor 4: "once" asserted
- **Helper change:** the M3 describe's `flaky` adapter, from this batch, now honours `ctx.skip`. With `listings` > 1, a resumed run reads its list again from the start.
- **Tests:**
  - `bulk.test.ts:1236`, "…is tried once in that run", now asserts `yielded` = `[["A","B","C"],["B"]]`.
  - New, `bulk.test.ts:1252`, "an item that failed is tried once in a run even where the source asks `skip` for it twice (its list read again)". It asserts that `yielded` is `[["A","B","C"],["B"]]` and that B has exactly two lines, "First reason." and "Second reason.".
- **Mutation:** with `this.retry.delete(item.key)` removed (`run.ts:1180`), the new test fails: `[…,["B","B"]]`. Restored.

### Minor 5: FR-660 fails closed
- **Test:** `bulk.test.ts:2220`, "FR-660 (fail closed): the rules made unreadable between two items…". Between the two items, a folder is put where `governance.yaml` was (EISDIR). Only item 1's title search is made. The file is put back in a `finally`.
- **Mutation:** with `currentLookup` made never to rebuild, this test fails (two searches), and so does the existing FR-660 test. Restored.

### Resume for a batch that stopped as `failed`
**Where a `failed` batch is seen:**
- **The run step** never stays on a failed batch: `StepRun` hands any ended state to the report (`ENDED`, StepRun.tsx:14 and :127).
- **The address (D1)** opens a `failed` batch on its report (`LIVE` in ImportWizard.tsx is running, paused or interrupted).
- **The list of recent imports** (Source step) links each entry to that report. The review queue's picker (`routes/import.tsx`) is not a list of runs to resume.

**Built:**
- `StepReport.tsx`:
  - new prop `onResumed?()` (:143-148);
  - `resume()` (:185-202), with a ref guard so a double click sends one request; a refusal is shown with `ErrorNote` (`errorText`) and the button comes back;
  - the button (:403-407): the same "Resume" (`ao-import__primary`), sending the same `api.resume(batchId)` (POST `/imports/:id/resume`). It is shown when `report.state === "failed"`, the import is not undone, and the kind is not `profile-capture`. It sits beside "Undo import", and each is disabled while the other is in progress.
- `ImportWizard.tsx`:
  - `resumed()` (:310-317) clears the run error, sets `arrived`, and goes to the run step;
  - `StepRun` then follows the batch as after a pause, and the Run heading takes focus, since the button is gone with the report.
  - The callback is passed (:412) unless the batch is the Zotero sync's: `syncOwned` (:116), set from the D1 listing's `origin` (:182) and cleared for a batch started here (:290).
- `api/import.ts`: `BatchSummary.origin?: "zotero-sync"`, a field the service already sends (`listBatches`).

**Offered only where the resume can work:**
- A sync's batch: the service refuses it (`routes/import.ts:148, 164`, `belongsToSync`; the sync resumes its own, R250 k).
- `profile-capture`: the engine refuses it (`run.ts:2921`).

Every other failure can be resumed safely, because the engine and service refuse the unsafe cases with their own sentences, which the report shows:
- finished/undone: `run.ts:2920`;
- a missing source: `:2923`;
- the rules: `preflight`;
- a lock: PROJECT_LOCKED;
- a project left refusing writes (R436 d): refused until it is reopened, then it resumes (`disk-full.test.ts` R436 d tests).

**Tests** (`ImportWizard.test.tsx:818`, describe "a batch that stopped as failed can be resumed from its report (R781)", 6 tests):
1. Opened from the address on a failed import:
   - the sentence is shown, and so is Resume;
   - a double click while the answer is held sends ONE request;
   - the Run heading takes focus;
   - events then show "5 of 10 items" and Pause.
2. A run that ends as `failed` lands on its report, which offers Resume; one request, then the Run screen.
3. Finished and undone reports offer no Resume.
4. After undoing a failed import, Resume is gone and no request was sent.
5. A failed batch with `origin: "zotero-sync"`: no Resume.
6. A refused resume (423): the sentence is shown, the report stays, and the button is enabled again.

Tests 1, 2 and 6 failed first ("Unable to find role=button name Resume"). Tests 3–5 are guards. A mutation removing both the ref guard and the disabled state makes test 1 fail (`[…(2)]`).

**Service:** a test that a `failed` batch can be resumed already exists: `apps/library-service/src/import-disk-full.test.ts:137` and `:174` (`POST /imports/:id/resume` → 200, every item once). No new test was needed.

### Minor 7: the sync says the disk is full
- **How reasons become sentences:** each ending is a `ZoteroSyncReason`, and `ZOTERO_SYNC_REASON_TEXT` (shared) gives its sentence. The screen (`ZoteroSync.tsx`) and the CLI read that map, so no screen line was needed.
- **Built** (a few lines):
  - the reason `"disk-full"` in the shared union and list (`packages/shared/src/api/zotero-sync.ts:51, 202`);
  - its sentence (:234-235);
  - the library's union and list (`zotero-sync-settings.ts:84-85, 109`; the history file accepts it);
  - the runner (`zotero-sync.ts:557-560`): a `failed` batch whose record carries `DISK_FULL_NOTE`, or whose stop note is kept in memory because the record could not be saved (`unsavedStops`), ends `failed / disk-full`. Lock and rules come first, as before.
- **Tests** (`zotero-sync.test.ts:1392`, the describe "R781 (Minor 7)…"; `./sqlite-copy.js` is mocked at :72 so that `statfsFree` answers 10 MB for one attachment's folder):
  - Too little room for Two's download ends `failed / disk-full`, and `zoteroSyncReasonText` gives the new sentence. The history holds the same. No "Two" source exists, every stored source has its asset, and Two's file was never requested. **Failed first** (reason "error").
  - A sync that fails for another cause (the index broken) keeps "Something went wrong during the sync." (guard).
- **Existing test changed:** `packages/shared/src/api/zotero-sync.test.ts`, "one sentence for every reason…": the length goes from 21 to 22, because a reason was added. In the plan's sentences test, the new sentence is added to `want`. Nothing was loosened.

### Researcher-visible sentences, new
- On the Zotero sync screen and in its history: "The sync stopped because the disk is full. Free some space, then sync again."
- "Resume" (an existing word, the same button) now also appears on the report of an import that stopped as failed.

### NEEDS A RULING
5. **`extractArchive` hides a full disk.** `zip.ts:314-319` and `:325-330` wrap every write or other error (ENOSPC included) as `UnsafeFileError("zip-invalid")`. Two consequences:
   - the Zotero unpack mend (Minor 2) and the bulk ZIP path's R436 a (`scan.ts:337`) see a full disk only in tests that mock `extractArchive`;
   - a real full disk while unpacking makes the archive "unreadable" (one failed line), or makes the Zotero item "failed".

   Options:
   - (a) In both catches of `zip.ts`, let an error with code ENOSPC or EDQUOT through unchanged. The callers: bulk scan, Zotero Web, restore and attach. The restore and attach would then see a raw ENOSPC, which their own disk-full handling may or may not turn into a sentence. Check each.
   - (b) Leave it.

   Recommendation: (a), as a small follow-up, with a test that fills a real write (for example, a writer seam in `zip.ts`).

### Runs (single files, `nice -n 10`, last summary line)
- **Library:**
  - bulk 113
  - disk-full 20
  - bulk-abandon 50
  - zotero-web 99
  - zotero-sync 80
  - zotero-sync-settings 27 passed, 1 skipped
  - zotero-sync-settings.processes 12
  - zotero-gone 26
- **Shared:** zotero-sync 20.
- **Service:**
  - import-disk-full 2
  - import-disk-full-answer 3
  - zotero-sync-routes 43
  - zotero-web-resume 3
  - lock-clears-import-memory 15
  - server 166 passed, 1 skipped
- **UI:**
  - ImportWizard 64
  - ImportWizard.firstReads 20
  - StepReport 25
  - dialogs.r145 42
  - ZoteroSync 62
- **CLI:** zotero 30.
- **Typechecks:** clean for `@ao/shared`, `@ao/library`, `@ao/ui`, `@ao/library-service` and `@ao/cli`. No CSS was touched.
- **Not run:** `zotero-conflict`, `test-switches` and `zotero-web-files.scale`. They import `zotero-web.js` but no code they use was changed, apart from the one unpack line.

### Ruling on NEEDS A RULING 5: the full disk is no longer hidden in `extractArchive` (commit d33cdc9)
- **Mend:**
  - `extract/zip.ts:320-321`: in the entry write's catch, `if (isDiskFull(err)) throw err;` comes before the wrap.
  - `:333`: the same in the outer catch, which covers a folder or file that cannot be created for a full disk.
  - Every other error is wrapped as before.
  - The doc comment says so (:218-224).
- **One `isDiskFull`, moved and not copied.**
  - Its body moved unchanged from `import/bulk/space.ts` to the new `fs/disk-full.ts`. `space.ts` re-exports it, so every import and the package export are unchanged.
  - Why: importing `space.ts` from `extract/` would have pulled in the batch and repo modules (`batch.ts` → `repo.ts`) beneath the archive layer, which `docx` and `epub` also use.
- **EDQUOT:** `isDiskFull` counts it, so a quota exceeded is let through in the same way (tested).
- **What happens on that path in a real run:**
  - The bulk scan (`scan.ts:328-337`) removes the whole `zip-N` unpacking folder (`fsp.rm(dest, recursive)`), then rethrows the full disk.
  - The run stops with "The import stopped because the disk is full. Free some space, then resume the import.". No line is written for the archive and nothing of it is stored. A resume imports its files once.
  - Zotero Web (this round's unpack mend): the half-unpacked `<file>.d` folder stays in the batch's work folder until the run removes that folder after the end flush (`run.ts:1280`). The item is not stored.
  - A restore of a backup now receives the raw ENOSPC (before: "zip-invalid"). It removes its staging folder (`backup.ts`, its catch), and the service answers DISK_FULL: "The disk is full. Free some space and try again." (`errors.ts:222`).
- **Tests, each seen failing first:**
  - `extract/zip.test.ts`, describe "a full disk in the middle of an entry is let through (R781)". The seam is a `vi.mock` of `node:fs`'s `createWriteStream` and of `node:fs/promises`'s `open` (the layer had no writer seam of its own: R454's hold on `open` was the only one, and it was extended). The first chunk is written, then the next write fails.
    - ENOSPC and EDQUOT: the error that leaves is the disk-full one, not `UnsafeFileError`, and half the entry is on disk for the caller to remove. **Failed first.**
    - A sparse (restore) unpacking does the same. **Failed first.**
    - Guards:
      - EIO is still `UnsafeFileError` "zip-invalid".
      - An escaping path (`../x.txt`) and a symlink entry are still `UnsafeFileError` "zip-path", with the full disk armed and never reached.
      - Two entries on one file: the later one is still refused.
  - `import/bulk/disk-full.test.ts`, "R781: a REAL unpacking that meets the full disk in its writer…". The fault is in `node:fs`'s `createWriteStream` for files under `…/zip-N/` (below the wrap, through the real `extractArchive`). The test asserts:
    - the batch stopped with the sentence (`stoppedFull`), `stopCause` ENOSPC;
    - no journal line;
    - nothing left in `.tmp`;
    - no source;
    - a resume brings in the three files once.

    **Failed first** ("finished": the archive had been one "unreadable" line).
- **Runs** (single files, `nice -n 10`): `zip` 11, `disk-full` 21, `bulk` 113, `bulk-abandon` 50, `zotero-web` 99, `extract` 43 passed / 2 skipped, `export/backup` 23. Typecheck is clean for `@ao/library` and `@ao/library-service`. `git status --short` is empty, and no permission check refused anything.
