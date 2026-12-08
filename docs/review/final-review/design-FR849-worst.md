# FR-849 with FR-850: a design under the worst-case lens

Checkout read: `/home/user/AlexandrineOxiana/.claude/worktrees/fr-837`, branch `fr-837-working-copies`, commit 908fe52. Read only; nothing run. Paths below are under `packages/library/src/` unless they say otherwise. Every line number was read by me in that checkout.

## 0. The three questions FR-849 says must be settled first

**Q1. Is the decision "duplicate" final when it is taken?** Yes, for the batch.
- `importItem` (`import/bulk/run.ts:1887-1895` same file; `:1929-1931` same DOI/ISBN or same file by the candidate key) returns `this.queue({ outcome: "duplicate", … })`. `queue` (`:1613-1617`) only pushes a pending journal line. The main loop sets it as the item's latest line (`:1237-1238`).
- Nothing takes it back. On a resume the item is passed by (`passes`, `:865-867`: only a `failed` line without a source is tried again, `:941`).
- The recheck at the group's store (`recheck`, `:2127-2140`, called from `flushInner` `:2147-2158`) is the other place. It turns an item that was QUEUED (not yet stored) into a duplicate, or into a merge, when another store in the project got there first (`othersStored`, `:2112-2118`). That decision is final as well: the item leaves the group (`:2153`, it is not pushed to `still`) and is never queued again.
- So: once an item reads "duplicate", nothing in the batch reads its files again. Its unpacked or downloaded copy is needed by nobody from that moment.

**Q2. Does a destroyed file still count for the duplicate check?** It depends on where the check looks, and the two places disagree.
- The index: no. `indexSource` leaves destroyed assets' hashes out of the duplicate keys (`index/db.ts:412-416`, comment: "a re-import is not 'already here'"). `BatchDedupe.indexed` reads them (`import/bulk/dedupe.ts:49-52`, `findSourceBy` `index/db.ts:629-631` through `v_hashes`). When the index is rewritten after a destruction I did not trace.
- The batch's own memory: yes. `BatchDedupe.add` (`dedupe.ts:159-161`) maps every stored ORIGINAL's sha to its source, and `bySha` / `storedBySha` (`:55-67`) answer from that map first; `alive` (`:43-45`) asks only whether the SOURCE exists (`hasSource`), not whether the file does. A source whose original was destroyed still exists.
- So within one running batch: an item whose bytes equal a file THIS batch stored, which was destroyed meanwhile, reads "duplicate" ("The same file is already in the project.", `:281`), while the same item in a new batch would be imported again.
- Zotero Web is a third place: `fileKnown` (`:1670-1681`) asks `hasAssetEntry` (`:1684-1693`, "any status"), so a destroyed file of a known item is NOT downloaded again. Good for this fault: no new copy of a destroyed file comes from there.
- For FR-849 the answer does not matter once the design below is built: the duplicate's copy goes the moment the decision is taken, whatever it matched. Whether the batch's memory should follow the index is a separate behaviour question (open question 5).

**Q3. What does a later item naming the same file read?**
- Today, for a file another item STORED: the stored copy is removed (FR-837), so the later item's `stat` (`:1787`) finds nothing and it reads the file note "attached file no longer present" (`ENGINE_FILE_NOTES.vanished`, `:167`); with no reference metadata and nothing kept, the item is `failed` with `REASONS.missing` (`:1896-1898`). Before FR-837 it read "same file as another item in this batch" (`:168`, through `fileOwners`, `:1806-1810`).
- Once FR-849 removes a non-stored item's copy too, the same happens for a file a duplicate or a failed item claimed: a wording change of the same kind, in a case no adapter of today can produce (below). Building FR-850's map in the same step keeps both answers as they were before FR-837 (section 2, step D).

**Can one work-folder file be named by two items today?** I checked every adapter that writes under the batch's work folder (`grep workDir`: `bulk/scan.ts`, `zotero-web.ts`, `zotero-local.ts`, `calibre.ts`, `sqlite-copy.ts`).
- Archive entries: one item per entry (`scan.ts:380-385`); two entries that would be one name (case or Unicode folding) are refused before they are written (`extract/zip.ts:277-283`), and each file is written with `wx` (`:319`). Two archives get `zip-1`, `zip-2` (`scan.ts:314`). An item yielded twice is skipped by its key (`run.ts:1216-1219`).
- Zotero Web: one folder per attachment key (`zotero-web.ts:1169-1171`); an attachment has one parent, a top-level attachment is its own item.
- Zotero Local and Calibre: only their database copies lie in the work folder, and those are not item files; the items' files lie in the person's Zotero storage or Calibre library.
- Folder, BibTeX/RIS and the other adapters: files outside the work folder (`refman.test.ts:1152-1166` pins "same file as another item in this batch" for two references naming one FOLDER file; untouched here).
- Conclusion: the FR-850 entry is right. No adapter of today names one work-folder file in two items. A synthetic adapter can (the test file's `archiveOf`, `fr837-bulk-copies.test.ts:561-585`, yields any paths it likes), so the case is testable.

**Is FR-850 built with FR-849?** I recommend yes (open question 2): the map that keeps its answer is written by the very step this design adds, it costs about six lines, it needs no new words, and FR-849 otherwise widens FR-850's wrong answer from stored items to every settled item.

## 1. WHAT HAPPENS TODAY (time line of each file)

### 1a. An unpacked archive entry
1. `zipItems` (`import/bulk/scan.ts:309`) makes `.tmp/batch-<id>/zip-<n>/` (`:314`) and unpacks the WHOLE archive at once (`extractArchive`, `extract/zip.ts:272-326`; each file `wx`, mode 0600, `:319`). Plain, also in an encrypted project.
2. Entries are yielded one by one (`scan.ts:371-386`).
3. The engine: `prepareFiles` (`run.ts:1779`) `stat`s the path (`:1787`), takes the real path (`:1791-1793`), refuses a file of the library's own folder (`:1797`), checks the owner (`:1806-1810`), sniffs the type (`:1811`), CLAIMS the file (`fileOwners.set(real, item.key)`, `:1817`), hashes it (`:1824-1828`).
4. Its outcome:
   - stored at once (`createOneInner`, archive entries are never grouped, `:2061-2070`): removed right after the store by `dropStored` (`:2286`, FR-837);
   - merged (`mergeInner` `:2456`): removed after the change;
   - **duplicate** (`:1894`, `:1930`, `:1931`): NOT removed;
   - **failed** before or in its change (a refused merge, `changeSource` throwing before `:2456`; `revalidate` failing `:2431`; any throw caught by `item()` `:1402-1403` → `itemError` `:1491`): NOT removed.
5. The main loop records the outcome (`:1238`) and asks for the next entry.
6. When the scan leaves the archive, the generator's `finally` removes `zip-<n>` with a plain `fsp.rm` (`scan.ts:387-391`). A duplicate's or a failed entry's copy lives until then: every later entry's checks, look-ups, stores and OCR waits.

### 1b. A Zotero Web download
1. `.tmp/batch-<id>/zotero-web/<attKey>/<file>` (`zotero-web.ts:1069-1070`, `:1168-1171`), plain. Not downloaded again when the source already has an entry for that attachment version, destroyed or not (`run.ts:1670-1681`).
2. Yielded with its item (`zotero-web.ts:1264`). Not read by the adapter afterwards.
3. Claimed in `prepareFiles` as in 1a.
4. Outcome:
   - grouped and stored (`flushInner`, store `:2175-2199`): removed at `:2201`;
   - updated (`:2662`), unchanged inside `updateInner` (`:2554`): removed;
   - **duplicate** (`:1894`, `:1930-1931`, or at the recheck `:2153`): NOT removed;
   - **failed** (revalidate in the group `:2163-2167`; a refused or failed update, `changeSource` throwing before `:2662`; a throw in the group's per-item fallback `:2232-2239`): NOT removed;
   - left in a lost group (see "found on the way" in section 3): NOT removed.
5. `cleanup()` (`run.ts:1037-1051`) removes the whole work folder plainly at the batch's end (`:1338`) or at a suspend (`:1323`). At a lock, `cleanupAtLock` (`:1029-1033`) removes it at once with `holdPlace` (plain, synchronous; FR-825).

### 1c. An item passed by on a resume (found on the way)
- A resumed archive batch unpacks the whole archive again (`ensureWorkDir` empties the folder, `:1012-1013`; `zipItems` does not ask `skip`). Every entry already in the journal is yielded and passed by (`:1230-1233`) without `prepareFiles`. Its fresh unpacked copy — a byte copy of a STORED file, the one created by the earlier run — lies until the archive's end and is removed plainly. This is the FR-837 shape on a path FR-837 did not cover. (Zotero Web does not download a passed item: `skip`, `zotero-web.ts:1127`.)

### 1d. After a crash
- `batch-<id>` is a stale work folder (`tmp-registry.ts:24-26`); the open sweep (`repo/repo.ts:598-599`) and `removeStaleTemp` (`worker-client.ts:1222`) call `removeStaleEntry` (`destroy-jobs.ts:314-317`), which overwrites only names a destruction set aside (`:296-306`) and removes `batch-*` plainly. A resumed batch also empties it (`run.ts:1012`).

### 1e. Outcomes, when their work-folder files go today and when they should

| outcome | where decided | today | should |
|---|---|---|---|
| created / needs review, at once | `createOneInner` `:2249` | at once (`:2286`) | unchanged |
| created, in a group | `flushInner` `:2175` | at once (`:2201`) | unchanged |
| merged | `mergeInner` `:2429` | at once (`:2456`) | unchanged |
| updated, zotero-back, conflict | `updateInner` `:2508` | at once (`:2662`) | unchanged |
| unchanged (inside the update) | `:2552-2555` | at once (`:2554`) | unchanged |
| unchanged (early, version equal) | `item()` `:1380-1386` | no file claimed (no download) | unchanged |
| **duplicate** (file, DOI/ISBN skip) | `:1894`, `:1930-1931` | archive end / batch end | at once, when decided |
| **duplicate at the recheck** | `:2130`, `:2134`, `:2136` via `:2153` | batch end | at once |
| **merge from the recheck** | `:2138` | at once (`:2456`) | unchanged |
| **failed: revalidate** | `:2163-2167`, `:2257`, `:2431` | archive / batch end | at once |
| **failed: refused or thrown** | `itemError` via `:1403`, `:2237` | archive / batch end | at once |
| deleted-here, gone, unreadable | `:1397`, `:1363`, `:1365` | no file claimed | unchanged |
| **passed by on a resume** | `:1230-1233` | archive end | at once (open question 4) |
| cancelled (item not yet asked, or in hand) | `:1234`, `:1266` | batch end (`cleanup`) | batch end; overwritten if a destruction is in progress (open question 3) |
| locked | `cleanupAtLock` `:1029` | at the lock, plainly | unchanged (FR-825's rule) |
| batch stopped (full disk, closing, recovery pending, folder not answering) | rethrown from `itemError` `:1494-1510`, `flushInner` `:2215-2227` | batch end (`cleanup`) | batch end; overwritten if a destruction is in progress (q. 3) |
| crash | — | next open / resume, plainly | unchanged (R896 5) |

## 2. THE DESIGN

### In words
When an item's outcome becomes FINAL — its journal line is set as the latest — the files it CLAIMED in `prepareFiles` that lie in the batch's work folder are removed at once, through the same helper FR-837 built (`dropStoredCopies`): only regular files whose real path is inside the run's own work folder; overwritten when a destruction is in progress in the project, unlinked otherwise; never throwing. That one step ("settle") is called at every place an outcome becomes final, whatever the outcome. For a stored item it finds nothing left and does nothing. A file whose real path is now claimed by ANOTHER item, or whose folder has an abandoned read outstanding, is skipped. Before removing, settle records the item as the owner of the removed files by the spelling the adapter gave and by the real path; a later item naming such a file reads "same file as another item in this batch" again (FR-850). Two smaller pieces close the tails: a resumed batch's passed-by items have their re-unpacked copies removed at once; and the batch's end-of-work removal overwrites when a destruction is in progress in the project and no read is outstanding in the folder.

Nothing new in `stored-copies.ts`, `destroy-jobs.ts` or `fs/shred.ts`: the destruction machinery is used as it is (`destroyingIn`, `shredPath`, the helper's guards). No library mutation is added (the removed files are the run's own scratch under `.tmp`, the class R896 ruled on), so nothing new needs governance, audit or the transaction marker (R26). No sentence a person sees changes.

### File by file: `packages/library/src/import/bulk/run.ts` only

**A. Two new fields of `Run`** (beside `fileOwners`, `:880`):
- `private claims = new Map<string, Array<{ given: string; real: string }>>()` — item key → the files it claimed (the path as the adapter gave it, resolved; and its checked real path).
- `private goneOwners = new Map<string, string>()` — a removed work-folder file's path (both spellings) → the item that claimed it.

**B. `prepareFiles(item)`** (`:1779`), two additions, in this order:
1. After `Run.notAnswering(f.path)` (`:1786`) and BEFORE the `stat` (`:1787`): `const gone = this.goneOwners.get(resolve(f.path))`; when it is defined and not `item.key`, push `{ note: ENGINE_FILE_NOTES.sameFile, reason: REASONS.duplicateFile }` to `out.dropped` and `continue` (FR-850; the existing words and the existing order of the notes).
2. At the claim (`:1817`), push `{ given: resolve(f.path), real }` onto `this.claims` for `item.key`.

**C. A new private method `settle(key: string): Promise<void>`** (beside `dropStored`, `:2295-2303`). Never throws. Steps in order:
1. `const mine = this.claims.get(key)`; none → return. `this.claims.delete(key)`.
2. For each claim: `this.goneOwners.set(given, key)` and `this.goneOwners.set(real, key)` (only when no other owner is recorded under that path).
3. Keep the claims for which `this.fileOwners.get(real) === key` (no other item owns it) and `!sourceFolderOutstanding(real) && !sourceFolderOutstanding(given)` (`fs/source-stop.ts:489`: no abandoned read is still running in that folder).
4. `if (!this.workDir || this.cutAtLock) return` (after a lock the folder is already gone and its place held: nothing to do).
5. `await dropStoredCopies({ root: repoLibrary(this.repo).root, projectId: this.projectId, work: this.workDir, paths: kept.map((c) => c.real) })` — the helper's own steps: realpath of `.tmp` and of the work folder, `within`, realpath of each path, `within(work, real)`, `lstat().isFile()`, then `shredPath` (falling back to `rm`) when `destroyingIn(root, projectId)`, else `rm`; every failure swallowed.

**D. The call sites of `settle`** (every place a line becomes an item's latest, in the order of the run):
1. Main loop `:1237-1238`: `if (entry) { this.latest.set(entry.key, entry); await this.settle(entry.key); }` — covers duplicate, failed (refused, thrown, revalidate), deleted-here, unchanged, and the stored outcomes (no-op).
2. `flushInner` recheck `:2153`: `if (e) { this.latest.set(q.item.key, e); await this.settle(q.item.key); }`.
3. `flushInner` revalidate failure `:2166`: after the `latest.set`, `await this.settle(q.item.key)`.
4. `flushInner` success: after the `dropStored` loop (`:2201`) and after the `latest.set` loop (`:2206`), `for (const q of group) await this.settle(q.item.key)` — no file left to remove; it records the owners and clears the claims.
5. `flushInner` per-item fallback `:2239`: after `this.latest.set(entry.key, entry)`, `await this.settle(entry.key)`. When `itemError` RETHROWS (a stop), no settle: the batch stops, the item keeps no line (a resume takes it again), and its file goes with `cleanup`.
- Not called: on any stop (`ProjectLockedError`, a cancel's `AbortError`, a full disk, a closing cut, `RecoveryPendingError`, `SourceFolderNotAnsweringError`). Those items keep no line, so their files may still be read by nothing but are not "final"; `cleanup` takes them (step F).

**E. A resumed batch's passed-by items** (open question 4; `:1230-1233`), a new private method `dropPassed(item: ScanItem): Promise<void>`, never throws, called right before the `continue`:
1. `if (!this.workDir || this.cutAtLock) return`.
2. For each `f` of `item.files`: `given = resolve(f.path)`; `real = await fsp.realpath(given).catch(() => null)`; skip when `real` is null, when `this.fileOwners.has(real)` (claimed by an item of this run), or when a read is outstanding in its folder.
3. Record `goneOwners` for `given` and `real` under `item.key`.
4. `await dropStoredCopies({ …, paths: [real…] })` (the helper re-checks `within` and the file type).

**F. `cleanup()`** (`:1037-1051`; open question 3). Only the last line changes, the held-place branch (`:1041-1048`) stays as it is:
1. `if (!this.workDir) return`.
2. When `destroyingIn(root, projectId)` AND `sourceReadsOutstandingUnder(this.workDir) === undefined` (`fs/source-stop.ts:496`): `await shredPath(this.workDir).catch(() => {})`.
3. Then, always, the existing `fsp.rm(this.workDir, { recursive: true, force: true }).catch(() => {})` (removes what a failed overwrite left, as the helper's fallback does).

### Size
About 45 lines of product in one file, no new export anywhere, no change to the reviewed helper or to the destruction registry.

## 3. WHAT EACH BAD MOMENT DOES

**A crash** (the process killed) between two steps. Nothing of `settle`, `dropPassed` or the new `cleanup` branch is on disk except the files themselves; the journal line of a duplicate or a failure is still pending in memory (`queue`, `:1613-1617`) until the next store or checkpoint.
- Between the decision and settle: the copy is in `batch-<id>`; the next open sweep or the next `resumePending` removes it plainly (`repo/repo.ts:599`, `worker-client.ts:1222`; R896 5: a start does not overwrite an interrupted import). A resume empties the folder (`:1012`) and decides again. Known and bounded: until the next start.
- During the helper's overwrite: a partly zeroed file in `batch-<id>`, removed plainly at the next start. Same bound.
- After removal, before the journal line is written: the resume unpacks again (it never reads the old folder) and decides again; the fresh copy is settled again.
- During `cleanup`'s overwrite: same as the first case.

**A lock** of an encrypted project in the middle.
- Before the decision: the read in hand is given up; the item ends with `ProjectLockedError`, rethrown (`:1501`); no settle; `cleanupAtLock` has already removed the folder (plain, FR-825's rule; not changed).
- Between the decision and settle: `cleanupAtLock` removes the whole folder synchronously and holds its place with an empty file. Settle then returns at step 4 (`cutAtLock`). Had it already passed step 4, the helper's `realpath` of each path fails (`ENOTDIR` through the held empty file) and nothing is touched.
- During the helper's overwrite: the lock unlinks the folder; the overwrite carries on into the unlinked file's handle and finishes; the helper's `rm` meets nothing. The held empty file is never touched (the helper removes only regular files INSIDE the work folder; the held file IS the folder's path).
- The batch then ends as at any lock, with its existing note "The project was locked during the import; unlock it and resume the batch." (`:1304`).

**A destruction** in the project.
- Already in progress when the item settles (anywhere from `beginDestruction` to `endDestruction`): `destroyingIn` is true, so the copy is overwritten (`shredPath`) and removed. The overwrite is not ORDERED before the destruction's return (accepted for FR-837, R896 1g); a destruction that returns while it runs leaves at most the moments of one file's overwrite.
- Arriving between the helper's `destroyingIn` check and its `rm`: the file is unlinked, not overwritten, within the same few milliseconds (accepted, Ruling A).
- Arriving after settle: nothing of the item is left in the work folder.
- Held at its worst moment (the seam `betweenPlanAndChange`, or a long change): every item settled meanwhile is overwritten. The cost is one write pass over each such item's own files (Ruling A: the whole project, no blanket overwriting otherwise).
- A destruction that then FAILS: the copy was a duplicate's or a failure's, needed by nobody; it is gone either way.
- The decision "duplicate" is not undone by the destruction (Q1). The item keeps "duplicate" although what it matched is destroyed. That is today's answer and is not changed here (open question 5).
- At the batch's end (step F): a destruction in progress makes `cleanup` overwrite what is left (unclaimed files, items of a stop). Without one it removes plainly, as today.

**An overwrite that fails** (an I/O error, a read-only file, a file another program holds open on Windows; the seam `shredSeams.failFor`): the helper falls back to `rm` (`stored-copies.ts:39`, pinned by FB1). When the `rm` fails too, the file stays until the archive's end (`scan.ts:391`) or `cleanup`, then the next start's sweep: bounded, not reported to anyone. `cleanup`'s failed overwrite is followed by its plain `rm` (step F3).

**A full disk.** Overwriting in place needs no new room on most file systems; on a copy-on-write one (APFS, Btrfs) it can fail with no room, and the fallback `rm` frees the space. A full disk in a store stops the batch before any settle (`:2222`, `:1506`); `cleanup` takes the rest.

**A link where a file was** (another program replaces a work-folder file or folder by a symbolic link between the claim and settle). The helper compares real paths (`within(work, real)`) and removes regular files only (`lstat`), so a link to a person's file is skipped and the link itself is removed plainly by the archive's end or `cleanup` (neither follows links). The gap between the helper's check and its open is FR-851's (listed; not touched here).

**A folder with an abandoned read still outstanding** (a stat or hash given up at a cancel or a lock that has not answered): settle and `dropPassed` skip its files (step C3, E2); `cleanup` does not overwrite (step F2) and removes plainly as today.

**Two at once.**
- Two batches: each settles only in its own `batch-<id>`; their stores are ordered by the project's queue (`serialStore`); a duplicate in batch A of a file batch B has queued is decided against B's placeholder only after B's group is stored.
- Two items of one batch naming one file (not reachable today): the second reads "same file as another item in this batch" (step B1, or the existing `fileOwners` check), and settle never removes a file whose owner is another item (step C3). So a queued group item's file is never removed under it.
- A batch beside a capture, an OCR or a viewing copy, a transcript edit: separate folders; nothing shared.

**Found on the way (not built; open question 6).** `flushInner` empties `this.group` (`:2146`) before its recheck loop (`:2150-2158`). A merge decided at the recheck that THROWS (a refused merge) leaves the loop: the items not yet rechecked keep no line and are not stored in this run; the error reaches whoever called `flush` — when that is `importItem` for another item, that other item reads `failed` with the merge's reason (`:1403`). Their files go with `cleanup`. Read, not run.

## 4. TESTS FIRST

All in `import/bulk/fr837-bulk-copies.test.ts` (open question 7), reusing its harness: `archiveOf` with its `before`/`written` hooks and `seen.afterEach` (`:554-586`), `inTmp(mark)`, `linkTo`, `zeroed`, `intact`, `retentionSeams.betweenPlanAndChange`, `shredSeams.failFor`, `destroyRaw`. Each test is seen failing first, by an assertion, not by a time-out.

| test | what it asserts | the line of the mend it catches if removed |
|---|---|---|
| **D1** two archive entries with the same bytes, then a third | counts created 1, duplicates 1; when the scan moves to the third entry, `seen.afterEach[1].exists` is `{first: false, second: false, third: true}` (the duplicate's file gone, not only at the archive's end) | the settle in the main loop (D1) |
| **D2** a project that already holds file X; an archive with a copy of X and a later entry; the batch held at the later entry; `destroyRaw` of X's asset returns | the item reads "duplicate"; after the destruction has returned, `inTmp(markOfX)` is `[]` | the settle in the main loop (D1) |
| **D3** as D2, the destruction planned and held before its change when the duplicate is decided; a hard link taken after the unpack | the link reads zeros over its full length | that settle goes through the helper (not a plain `rm`) |
| **D4** as D3 with no destruction | the link still reads the bytes (unlinked, not overwritten) | no blanket overwrite (`destroyingIn` asked, not `shredPath` always) |
| **D5** an entry whose DOI matches a source, `duplicates: "skip"` | reads "duplicate" with "A source with the same DOI or ISBN is already in the project."; its file is gone when the scan moves on | the settle in the main loop, for the DOI outcome |
| **R1** two non-archive work-folder items queued in one group (a synthetic adapter yielding paths under `zotero-web/`); before the flush another store in the project adds the first item's bytes; the batch held at a later item | the first reads "duplicate" (from the recheck); its file is gone while the batch is held; the second is stored and its file gone | the settle after the recheck (D2) |
| **V1** a queued group item whose work file is replaced by a symbolic link to a person's file before the flush | the item reads `failed` "changed"; the person's file is byte-identical with the same inode, plainly and with a destruction held | the helper's `within` on the real path; the revalidate settle (D3) does not follow a link |
| **F1** (replaces M2) a merge whose change is refused | counts merged 0, failed 1, the same reason as today; `seen.afterEach` shows the entry's file gone when the scan moves on | the settle in the main loop, for a failure |
| **F2** a Zotero Web update whose change is refused (the rules changed between download and change) | `failed`; the download is gone while the batch is held at a later item | the same, for an update |
| **F3** an item whose `create` throws an unexpected error (a seam) | `failed` with its kind; its file gone when the scan moves on | the same, for a thrown failure |
| **G1** a group store refused as a whole, then item by item, one item refused | the refused item's file is gone right after the flush, the stored ones too; the counts as today | the settle in the fallback loop (D5) |
| **O1** a synthetic adapter: item A (queued in a group) and item B naming A's file, B a DOI duplicate decided before A's group is stored | A is stored with B's bytes intact (byte-identical asset); B reads "same file as another item in this batch" | the owner check in settle (C3) |
| **O2** (FR-850) a synthetic archive: item A stored at once, then item B naming A's unpacked path | B's file note is "same file as another item in this batch", not "attached file no longer present" | the `goneOwners` check before the `stat` (B1) and its record (C2) |
| **O3** (FR-850 twin) item A a duplicate, then item B naming A's path | as O2 | the record in settle for a non-stored item |
| **P1** a folder batch with a duplicate of a stored file (the person's own folder file), plainly and with a destruction held; and the Zotero Local twin (a storage file) | the person's files are byte-identical with the same inode; counts duplicates 1 | the helper's `within(work, real)` reached from the new call site |
| **L1** an encrypted project locked right after a duplicate is decided and before the next item (the `before` hook) | the batch ends as at a lock with its existing note; no file under `.tmp` holds the duplicate's mark; nothing thrown from settle | settle step C4 and the helper's never-throwing |
| **X1** a destruction held, `shredSeams.failFor` matching the duplicate's file | the file is gone when the scan moves on (fallback); counts as without the failure | that settle uses the helper (its fallback) |
| **X2** the duplicate's folder made non-writable so that `rm` fails | the batch answers the same counts; the file is removed at the archive's end as today | settle never throws (a removal failure does not fail the import) |
| **RS1** (q. 4) an archive batch suspended after its first entry is stored, then resumed; held at the second entry | the first entry's re-unpacked file is gone; a `destroyRaw` of its asset while held leaves no file under `.tmp` with its mark | `dropPassed` (E) |
| **C1** (q. 3) a Zotero Web batch cancelled after an item is downloaded and before it is asked, a destruction held; a hard link to that download | after the batch has ended the link reads zeros over its full length | `cleanup`'s overwrite (F2) |
| **C2** (q. 3) as C1 with no destruction | the link still reads the bytes | `cleanup` overwrites only during a destruction |
| **T1** two batches of the same project at once, the same bytes in each | each settles only its own folder; the second batch's copy is intact until its own decision; one created, one duplicate | that settle passes the run's own `workDir` |

Not written as tests: a crash between two steps (no new state on disk; the sweep's plain removal of `batch-*` is pinned by `repo/txn-temp-sweep.test.ts` and `fr837-working-copies.test.ts`'s sweep tests); the FR-851 swap (listed).

## 5. WHAT DOES NOT CHANGE

- Every sentence: `REASONS.duplicateFile` "The same file is already in the project." and `duplicateId` (`:281-282`), `ENGINE_FILE_NOTES` (`:165-168`), the lock note (`:1304`), the batch report's counts and notes.
- Every outcome and count: an item reads exactly what it reads today, except a later item naming another item's removed work-folder file (FR-850: back to the pre-FR-837 answer).
- The journal: no new field, no new line; a duplicate's or a failure's line is still written with the next store or checkpoint.
- `dropStoredCopies`, `destroy-jobs.ts`, `fs/shred.ts`: untouched. Pinned by `fr837-working-copies.test.ts` (the helper's guards, the sweep's S1-S5, FB1's fallback) and `fr834-destroy-ends-jobs.test.ts`.
- The stored-item removals and their order before OCR: pinned by A1, A2, E1, Z1, M1, M3, U1, F1, UN1, UN2, FB1, OWN1, OWN2, MO1 (`fr837-bulk-copies.test.ts`).
- A person's own file is never touched: OWN1, OWN2, the R896 1d tests (`:422-445`), and P1 above.
- "same file as another item in this batch" for a folder file named twice: `import/refman.test.ts:1152-1166`.
- The lock's removal (`holdPlace`): `fr825-bulk-lock.test.ts`. Full disk: `disk-full.test.ts`. Abandoned reads: `bulk-abandon.test.ts`. Zotero Web: `zotero-web.test.ts`, `zotero-gone.test.ts`, `zotero-conflict.test.ts`. The dry run (`run.ts:3233-3370`): untouched.
- **One existing test changes:** M2 (`fr837-bulk-copies.test.ts:607-620`) asserts that a refused merge KEEPS the entry's file ("as before FR-837"). FR-849 as widened (R911 4) removes it. M2 becomes F1 only on the coordinator's word (open question 1).

## 6. OPEN QUESTIONS

1. **M2 and the failed items.** (a) Build the widened FR-849: every final outcome settles; M2 is replaced by F1 (its assertion inverted, its title "a refused merge's file goes when the scan moves on"). (b) Duplicates only; failed items keep their files to the archive's or batch's end; M2 stays. **Recommended: (a)** — R911 4 widened the fault to failures, and one rule ("an item's own files go when its line is final") is simpler to hold than a list of outcomes.
2. **FR-850.** (a) Build it here: the `goneOwners` check before the `stat` (B1) and its record in settle (C2); tests O2, O3; no new words. (b) Leave it listed, and widen its entry: after FR-849 a non-stored item's file also reads "attached file no longer present" for a later item. **Recommended: (a)** — the same step writes the map, a synthetic adapter reaches it, and (b) leaves FR-849 making FR-850 wider.
3. **The batch's end.** (a) `cleanup` overwrites the work folder when a destruction is in progress in the project and no read is outstanding in it, then removes it (step F; tests C1, C2). (b) Leave it plain: after this design what remains there is unclaimed files, items of a stop and a cancel's unasked item. **Recommended: (a)** — the batch's end can come long after a cancel (the last group's store and its OCR queueing, `:2213`, run first), and it is the one place left where a readable byte copy could outlive a destruction in progress; it costs nothing when no destruction runs.
4. **A resumed archive's passed-by entries** (found on the way, 1c: a fresh byte copy of a STORED file until the archive's end). (a) Build `dropPassed` here (step E; test RS1). (b) List it as a new entry. **Recommended: (a)** — the same class as FR-837 (a copy of a stored file), the same helper, the same step of the loop.
5. **A destroyed file in the batch's own duplicate memory** (Q2: `dedupe.ts:55-67`, `alive` asks only for the source). (a) Leave it and list it as a new entry for a ruling: within a running batch a copy of a file the batch stored and that was then destroyed reads "duplicate", while a new batch would import it again (`index/db.ts:412-416`). (b) Make the batch's memory follow the index here (the item would be imported again during the batch, bringing back the bytes just destroyed). (c) Ask the owner which is right for both places. **Recommended: (a)** — FR-849's copy goes at once either way, and (b) is a change of what the person gets, not of scratch files.
6. **The lost group** (section 3, found on the way: a recheck merge that throws leaves the rest of the group without a line and fails another item with its reason). (a) List it as a new entry, not built here. (b) Build it here (catch per item in the recheck loop, as the fallback loop does). **Recommended: (a)** — it is a fault of outcomes, not of copies; its files are bounded by `cleanup`.
7. **Where the tests go.** (a) New describe blocks in `fr837-bulk-copies.test.ts` (its harness: `archiveOf`, `inTmp`, `linkTo`, the seams). (b) A new file `fr849-unstored-copies.test.ts` with a copy of that harness. **Recommended: (a)** — M2 lives there, and a copied harness drifts.
8. **The process.** FR-849 is FULL process by its entry; FR-850 is "lighter" by its own. **Recommended:** one FULL process for both if 2(a) is taken, with mutations of each line named in section 4.

No new sentence is needed under any option.
