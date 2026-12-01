# Round 21, batch D — review (bulk import and Zotero import)

Worktree `.claude/worktrees/kg-3b`, branch `r21-d-bulk`, range 7a7125e..439554c (10 commits, 27 files). Reviewer did not build it. `git status --short` is empty at the end; every probe was removed by its exact name.

## Verdict: READY WITH FIXES

No Critical and no Important finding. Seven Minors, each a test that is owed or a gap that should be said; and one pre-existing observation for the coordinator.

## The change outside the brief (439554c): before, or introduced?

**It was there BEFORE the batch, on R721's own path: a cancel that interrupts a Zotero Web download.** At the base, `run.ts` ran `await this.cleanup()` in the `finally` after the scan loop's try/catch. It then ran the end-path `withSourceStop(this.ownStop, () => this.flush())` (R721) after that. Every run whose scan THREW therefore stored its group in hand from a work folder that was already removed. Runs whose loop ended normally flushed inside the try and were not affected. The scan throws on:
- a cancel during a download (AbortError);
- a full disk while unpacking (R436 a);
- a lock;
- any other failure.

For Zotero Web, the queued items' downloaded files live in that folder.

**Probe (the head test file, one test added and then removed):**
- One, Two and Three each have a PDF. `freeSpace` calls `h.cancel()` when it is asked for the last attachment's folder, so the cancel lands inside the download of One, with Three and Two queued.
- At the head, the batch is `cancelled` and Three and Two are stored with 1 asset each.
- With only the cleanup moved back to the base's place (the base's ordering, nothing else touched), the same probe stores Three and Two with **0 assets each**. FR-701 (iv)'s test fails the same way. Restored.
- The R721 tests ("cancel after 7 items" and the Zotero Web resume tests) never saw this, because they cancel between items, where the loop breaks and flushes inside the try.

The mend is right. The table below covers every way a run ends.

| Way out | Group in hand stored | Then the work folder | Where (head) |
|---|---|---|---|
| finished | flush inside the try | removed after the end-path flush | run.ts:1280 |
| cancel between items | flush inside the try | removed after the end-path flush | :1280 |
| cancel inside a download or unpacking (AbortError) | end-path flush (R721), files present (probe) | removed after it | :1272-1281 |
| failed (a full disk, M2, FR-701 iv, any error) | end-path flush | removed after it | :1280 |
| lock while running (ProjectLockedError → failed) | end-path flush refused (caught) | removed | :1280 |
| lock while paused / suspend | `checkpoint("paused")` flushed before the wait | removed before return | :1265 |
| library closing (closing cut) | not stored, by design (FR-749) | removed before return | :1265 |
| library closed at the end (LibraryClosedError on checkpoint) | flush tried first | removed in the inner `finally`, before the checkpoint throws | :1280 |
| kill | not stored; journal lacks the items | left behind; swept as an orphan `batch-…` (tmp-registry) or removed by `ensureWorkDir` on resume | — |

R729 N2 (the name is dropped before the removal) is unchanged. The round-19 guards pass:
- `bulk-abandon.test.ts`: 50 passed;
- `fs/source-wait.test.ts`: 15 passed;
- the service's `source-wait.test.ts`: 16 passed;
- `cancel-saved`: 4 passed.

## Findings

### Minor

1. **The out-of-brief mend has no test of its own for the R721 cancel path** (`run.ts:1272-1281`). It is pinned only through FR-701 (iv)'s test. The fault it mends was reachable at the base by a plain cancel (above).
   - Fix: add the probe as a test in `bulk.test.ts`, in the "Zotero Web batches resumed" describe. Cancel from `freeSpace` on the last attachment's folder, then assert that every stored source has its asset.

2. **FR-701 (iv): two of its three stop paths are unpinned, and a fourth still brings an item in without its file.**
   - Unpinned paths, both in `zotero-web.ts`:
     - the stated-length check (`:606-608`);
     - a full disk while the file is written (`:631`).
   - Proof: I put both back to the old note, and `zotero-web.test.ts` (96) and `bulk.test.ts` (110) still passed.
   - The compressed-file unpack (`:658-660`) still turns an ENOSPC into `note(failed)`. That item is stored without its file, which the ruling forbids. It is narrow: older clients only, after the `len*2 + 64 MB` check.
   - Fix:
     - a test each for the first two paths (a Content-Length above free − margin; a write fault with ENOSPC);
     - `if (isDiskFull(err)) throw err;` in the unpack's catch.

3. **M2: the margin is not pinned.** The new test sets `bulkSpaceSeams.fileMargin = 0` (`disk-full.test.ts:497`). With `+ fileMargin()` removed from `scan.ts:313`, all 19 tests pass.
   - Fix: one case with a non-zero margin, where free ≥ declared but < declared + margin.

4. **M3: "once" is not tested.**
   - With `this.retry.delete(item.key)` removed (`run.ts:1180`), both M3 tests pass.
   - The test named "…is tried once in that run" (`bulk.test.ts:1229`) fills `yielded` and never asserts on it.
   - The delete matters where an adapter asks `skip` again in one run (a Zotero Web listing restart).
   - Fix: assert `yielded`, and add a case where `skip(key)` is asked twice in one run.

5. **FR-660: the fail-closed path is not tested** (rules unreadable mid-run, `run.ts:1057-1059`).
   - By reading: `readGovernanceFile` answers an unreadable file with the SHA of the empty text, never `undefined`. The context is then rebuilt from `policy: null`, so `titleSearchAllowed` is false, which is right.
   - Fix: one test that makes `governance.yaml` unreadable between two items.

6. **FR-654 M3, open point 3 (the coordinator asked for its size): not a few lines. A follow-up.**
   - A failed container key is never yielded again when its retry succeeds, so its `failed` line stays the newest. The containers are:
     - an archive's `a.zip`, whose files come in as `a.zip!/…`;
     - the Zotero Web scan-level key `zotero-web:` (a refused key or an unavailable service);
     - a folder that could not be read.
   - The report and `countOutcomes` / `recordCounts` read the newest line per key. A mend therefore needs one of these, used by the counts, the report and the record alike:
     - a superseding journal outcome, known to `countOutcomes`, the report, undo and the screen's types;
     - a rule "a failed container key with later lines under it is not a failure".

     That is about 15–30 lines plus tests.
   - Behaviour today is no worse than the base: at the base, these lines also stayed failed and were never retried.

7. **FR-701 (iv) also changes the Zotero sync, and the report does not say so.**
   - The sync runs the same adapter. With under 64 MB free:
     - before: it finished with items lacking their file (`noSpace`, retried by the sync's retry set);
     - now: the batch fails, and the sync says "Something went wrong during the sync." (`zotero-sync.ts:557`, reason `error`).
   - This matches the base's behaviour between 64 MB and 200 MB, where `roomFor` (the 200 MB `fileMargin`) already stopped the batch the same way. The vague sentence for a full disk in a sync is pre-existing.
   - Fix: name it in the report. Whether the sync gets a disk-full reason is a ruling, not this batch.

### Observation (pre-existing, outside the batch)
The screen offers "Resume" only for `paused` and `interrupted` (`StepRun.tsx:76, 203`); the report step offers none. M2 and FR-701 (iv) stop a batch as `failed`, with "…then resume the import." The engine and the service resume it (proved by the tests), but the import wizard gives the person no button for a `failed` batch.

## Checked and holding

- **M1:**
  - mutations: without the prefix test, 2 tests fail; without the folder set, 1 fails;
  - probe: an NFC file `Café` with an NFD folder `Café/a.pdf`, in both orders → only the later entry is refused; NFC and NFD folders merge;
  - cost probe: 20,000 entries eight deep took 8.9 s, dominated by the writes (prefix sets are O(depth²) per entry).
  - A file and a folder of one folded name are refused, whichever comes first. Explicit `dir/` entries are skipped, as before.
- **M4:** the only caller is `OutsidePolicy.check`, and it compares real paths (`realOrNearest`). So `a/../b`, a trailing slash and an absolute path arrive normalised. `..` and `../x` stay outside; `..data`, `...` and `..c.pdf` are inside. Callers: `run.ts:1736` (prepareFiles), `:2032` (revalidate), `:3202` (dry run). Each reads `.ok` only. Mutation: 1 test fails.
- **M3:**
  - a probe with A stored, B failed, C and D pending (cancelled after 2, then resumed): 4 sources; the report shows items 4, needs-review 4, failed 0; A not stored again;
  - mutation with an empty retry set: both tests fail;
  - only lines with outcome `failed` and no `sourceId` are retried; the resume guard covers a lost line.
- **M2:**
  - it asks the work folder's parent (the library's `.tmp`, on the library's disk);
  - it throws `NoRoomError` and stops with `DISK_FULL_NOTE`, R436 a;
  - a disk that cannot tell answers Infinity, so the check passes, as `roomFor` does;
  - mutation without the check: the M2 test fails.
- **FR-660:** mutation (never rebuild) makes the FR-660 test fail. The cost is one read and SHA of `governance.yaml` per item. A lock between the fingerprint read and the look-up is covered: the context carries the lock stop, and `lookupContextFor` reads `isUnlocked`. The window is at most one item.
- **FR-658:** attach uses `!LOCATED_MEDIA.test(mime)`. The title search in `resolve.ts:429` is made only when `!LOCATED_MEDIA.test(mime)`, so a recording, video or image is never searched by title (coordinator's point 2 is confirmed). The sentence lives once (`lookup/context.ts:136`). The run, the dry run and attach use `titlesWithheld`.
- **FR-693:** the engine emits `listing` only for a fresh batch, before any total or done. The service passes a number only. The screen clears it on any event without it, including the end event of a batch cancelled while listing. 0 gives "Reading the list…", 1 gives "… 1 entry so far", 1,200 gives "… 1,200 entries so far" (UI test).
- **FR-701 (ii):** one `failureGroups`, in `@ao/shared`; the two old copies are gone; `StepReport.test.tsx` and `failure-cause.test.ts` are untouched and pass.
- **FR-701 (iii):**
  - mutations: without the lock listener, the lock test fails; without the close line, the close test fails;
  - undo and cancel clear it;
  - `lock-clears-import-memory.test.ts`: 15 passed.
- **FR-701 (iv):** mutation of the pre-download check makes the bulk and adapter tests fail. The changed test "checks free space before each download" asserts the new behaviour (throws a full disk, nothing yielded, no file asked for); nothing else in it was loosened.
- **`apps/library-service/src/state.ts`:** one line, inside `followBatch`'s publish of `import.progress`.
- Commits carry the session's trailers and no other model name.

## Mutations

| # | What was broken | Result |
|---|---|---|
| 1 | M1: no prefix test | 2 failed |
| 2 | M1: no folder set | 1 failed |
| 3 | M2: no check | 1 failed |
| 4 | M2: no margin | **survived** (Minor 3) |
| 5 | M4: old `within` | 1 failed |
| 6 | M3: empty retry set | 2 failed |
| 7 | M3: no `retry.delete` | **survived** (Minor 4) |
| 8 | FR-660: never rebuild | 1 failed |
| 9 | FR-701 (iii): no lock listener / no close | 2 failed |
| 10 | FR-701 (iv): pre-download note back | 2 failed (bulk and adapter) |
| 11 | FR-701 (iv): length check and write-ENOSPC back | **survived** (Minor 2) |
| 12 | Out-of-brief: cleanup back to the base's place | FR-701 (iv) test and the cancel probe failed |

All were restored with `git checkout --`.

## Runs (head, single files, `nice -n 10`)

Library:
- bulk 110
- disk-full 19
- zip 6
- outside 2
- bulk-abandon 50
- fs/source-wait 15
- attach 71
- cancel-saved 4
- space 18
- zotero-web 96
- zotero-sync 78

Service:
- source-wait 16
- lock-clears-import-memory 15
- zotero-web-resume 3

Shared:
- import-report 1

UI:
- ImportWizard 58
- StepReport 25

Typecheck is clean for `@ao/shared`, `@ao/library`, `@ao/ui` and `@ao/library-service`.

## Could not check
- On a real Mac:
  - M1 on APFS/HFS+ (case folding beyond `toLowerCase`, for example `ß` and Turkish `İ`);
  - whether `statfs` on a real nearly full disk answers as the seams do.
- The full service `server.test.ts`, `bulk.scale.test.ts` and the e2e scenarios were not run.
- The cost of FR-660's per-item governance read on a 3,000-item batch was judged by reading, not timed.

---

# Second look (fix round 439554c..d33cdc9, Ruling R781)

## Verdict: READY

No Critical and no Important finding. Two Minors are left, each a test that is owed; neither blocks the join.

## 1. A full disk is no longer called an unsafe archive (d33cdc9)
- **Can an unsafe archive now slip through, or be reported as a full disk?** No. Every unsafe check runs before anything is written, and throws `UnsafeFileError` before any write can fail:
  - names, links and limits in the first pass;
  - the duplicate and case-fold sets;
  - the per-entry traversal check (`zip.ts`, before `pipeline`).

  The archive cannot make up an ENOSPC: the code comes only from file-system calls, and yauzl's errors carry no `code` and no `cause`. The guards in `zip.test.ts` pass with the full disk armed: an escaping path, a link and two entries on one file are still refused as unsafe.
- **The one way an archive can now be "a full disk":** a "bomb" entry on a disk that really fills before yauzl's too-many-bytes check fires. The batch then stops, resumable, and a resume with room meets the bomb check. That is right.
- **What is left on disk:**
  - The bulk import removes `zip-N` (`scan.ts:327`). The real-unpack test asserts that `.tmp` is empty.
  - Zotero Web: `<file>.d` (`zotero-web.ts:642`) stays until the run's work-folder clean-up (`run.ts:1280`).
  - The restore removes `.creating-…` (`backup.ts:2193`).
  - After a kill at that moment, nothing stays for good. `batch-*` folders under `.tmp` and `Projects/.creating-*` are both swept when the repository opens (`tmp-registry.ts:13`, `repo.ts:571`).
- **The restore's report changed in one way only, for the better:** a full disk mid-restore used to be `UnsafeFileError`, so `notABackup` recorded the backup in the audit log as unreadable (`backup.ts:2014, 2030`), which was wrong. It is now a raw ENOSPC, and the service answers DISK_FULL ("The disk is full. Free some space and try again.", `errors.ts:222`). Every other refusal is unchanged; `export/backup` passes 23.
- **The move of `isDiskFull`:** every import goes through `space.ts`'s re-export or the package index. Typechecks are clean for `@ao/shared`, `@ao/core`, `@ao/library`, `@ao/ui`, `@ao/library-service` and `@ao/cli`.

## 2. Resume for a failed batch
- **Where it is offered:**
  - the report (`StepReport.tsx:403`);
  - the run's end lands there (`ImportWizard.tsx` `ended`);
  - so do the address (D1) and the recent list, which links through the address.
- **Where it is refused, and why:**
  - A sync's batch: the service answers 409 `belongsToSync` (`routes/import.ts:148, 164`). The screen hides the button by `origin` (`ImportWizard.tsx:182`; test 5).
  - `profile-capture`: the engine refuses it, "Profile captures are resumed by capturing the profile again." (`run.ts:2921`).
- **A double click sends one request.** The button's `disabled` state alone holds this: with the ref guard broken, the six tests still pass, so the ref is a second, redundant guard.
- **After a resume**, the run screen follows the batch and its heading takes focus (test 1).
- **A failure that cannot be resumed** (the source gone, the rules, a lock, a project refusing writes): the service answers with its own sentence, the report shows it through `ErrorNote`, and the button comes back (test 6, a 423).
- **A finished batch:** no button. Breaking this (offering Resume for `finished` too) fails test 3.

## 3. The sync's `disk-full`
- **The sentence:** "The sync stopped because the disk is full. Free some space, then sync again." It is word for word in the shared table and in the test's `want`. It is shown through `zoteroSyncReasonText`, like the other reasons.
- **The history:** its reason list gained `disk-full` (`zotero-sync-settings.ts:109`).
- **Other enumerations:** the screen, the CLI and the service route have no per-reason lists; the CLI's exit codes test `rules-denied` only.
- **The scheduler:** it has no retry rule per reason. A failed automatic sync runs again at the next interval only (30–240 min) and resumes its batch, so a `disk-full` sync does not loop. The scheduler tests pass 43.
- **Another cause** keeps "Something went wrong during the sync." (tested).
- **The one existing test changed** (21 → 22) is right.

## Findings

### Minor
1. **The sync's in-memory branch is unpinned.** In `zotero-sync.ts:558`, `unsavedStops.get(result.batchId)?.note === DISK_FULL_NOTE` survives mutation: 80 tests pass. On a full disk the batch record often cannot be saved either, so this is the likely real case.
   - Fix: one test that fails the record's save as well (the `disk-full.test.ts` faults `record: 99, journal: 99`) and expects `failed / disk-full`.
2. **`profile-capture` is unpinned.** `NOT_RESUMED_HERE` (`StepReport.tsx:151`) has no test: a failed `profile-capture` report should show no Resume. Without the check, pressing Resume only shows the engine's refusal sentence.
   - Fix: one guard test in the R781 describe.

## Tests owed by the first look: present, not loosened
The tests owed by the first look are all present. The test diff removes only helpers that were then rewritten and the 21 → 22 count; nothing was loosened or deleted.

## Mutations (second look)

| What was broken | Result |
|---|---|
| `zip.ts`: both `isDiskFull` rethrows removed | 3 zip tests and the real-unpack test in `disk-full` failed |
| `zip.ts`: the outer rethrow only | the same 4 failed (the inner one alone is not enough, so both lines are pinned) |
| `zotero-web.ts:661`: unpack rethrow removed | the compressed-unpack test failed |
| `zotero-sync.ts`: `disk-full` → `error` | the R781 sync test failed |
| `zotero-sync.ts`: `unsavedStops` branch off | **survived** (Minor 1) |
| `StepReport`: ref guard off (disabled kept) | survived; `disabled` still guards the double click |
| `StepReport`: Resume also for `finished` | test 3 failed |

I did not repeat the mutations for Minor 1 (the ordering), Minor 4 (`skip` twice) and Minor 5 (fail closed); the fix report records each as failing under its mutation. All files were restored, and `git status --short` is empty.

## Runs (single files, `nice -n 10`)

Library:
- zip 11
- disk-full 21
- bulk 113
- bulk-abandon 50
- zotero-web 99
- zotero-sync 80
- export/backup 23
- extract 43 passed / 2 skipped

Shared:
- zotero-sync 20

UI:
- ImportWizard 64
- StepReport 25
- ZoteroSync 62

Service:
- zotero-sync-scheduler 43
- import-disk-full 2

Typecheck is clean for six packages: `@ao/shared`, `@ao/core`, `@ao/library`, `@ao/ui`, `@ao/library-service`, `@ao/cli`.

## Could not check
- A real full disk on a Mac (all ENOSPC here comes from seams).
- `server.test.ts`, the e2e scenarios, and `desktop` and `browser-extension` (not typechecked: they do not import the moved function).
