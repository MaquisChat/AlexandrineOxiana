# FR-849 with FR-850: design (the small lens)

Read from the checkout `.claude/worktrees/fr-837` (branch `fr-837-working-copies`, 908fe52). Every line number below is one I read there myself. Nothing in that checkout was run or changed.

Lens: the smallest change that truly closes the gap, reusing what FR-837 built. The mend is about a dozen product lines in one file (`packages/library/src/import/bulk/run.ts`). `stored-copies.ts`, `destroy-jobs.ts` and `fs/shred.ts` do not change.

## 0. The three questions FR-849 says must be settled first

**Q1. Is the decision "duplicate" final when it is taken? Yes.**
- A duplicate is decided in `importItem`: by the first file's hash at `run.ts:1894`, and by a certain identifier match at `:1930` (same file) and `:1931` (`duplicates: "skip"`).
- When the match is a queued placeholder, the group is stored first and the lookup is made again (`:1890-1893`, `:1924-1928`). So the match is always a stored source, never one that might still fail.
- A queued item can also become a duplicate later, in `recheck` (`:2127-2140`) at its group's store. That is the check the entry places "about :2148-2158"; it is now at `:2148-2160`, where `flushInner` calls `recheck`. This recheck only turns a planned store into a duplicate or a merge. Nothing ever turns a duplicate back into a store.
- After `queue()` the outcome sits in `latest` and the item is never looked at again in that run (`passes`, `:865-867`).
- Its journal line waits in `pending` until the next store or checkpoint. If the process crashes before then, a resume takes the item up again from a fresh unpacked or downloaded copy, made in a fresh work folder (`ensureWorkDir`, `:1008-1019`, removes and remakes it).
- Conclusion: nothing in the run reads a duplicate's work-folder file after the decision. It can go at once.

**Q2. Does a destroyed file still count for the duplicate check? It depends where the match comes from, and the two places disagree.**
- **The index: no.** `indexSource` (`index/db.ts:412-417`) leaves a destroyed asset's hash out of the duplicate keys. The comment there reads "a re-import is not 'already here'". A file stored before the batch and destroyed before the item's turn is therefore not a duplicate: the item is created again, as a new source.
- **The batch's own map: yes.** `BatchDedupe.add` (`import/bulk/dedupe.ts:159-161`) puts every original's hash into the map whatever its status. `bySha` and `storedBySha` (`:55-68`) trust that map whenever the source still exists (`alive`, `:44-46`, asks only whether the source exists). A file stored by THIS batch and destroyed while the batch runs therefore still makes a later identical item a "duplicate", with the reason "The same file is already in the project."
- Zotero Web's `fileKnown` (`run.ts:1675-1686`) also counts a destroyed asset entry. That is on purpose (Z4): such a file is not downloaded again and is noted as removed here.
- This design leaves Q2 as it is (open question 2). After the mend the duplicate's copy is removed at its decision either way. The disagreement now changes only the outcome and the words the person reads, not what is left on disk.

**Q3. What does a later item naming the same file read?**
- Today, the later item reads one of two things:
  - "attached file no longer present" (`ENGINE_FILE_NOTES.vanished`) when the first item was stored, because FR-837 removed the file and the later item's `stat` (`:1786-1790`) finds nothing.
  - "same file as another item in this batch" (`sameFile`, `:1806-1809`) when the first item was NOT stored. The file is still there and `fileOwners` (`:880`, set at `:1817`) holds the first item, keyed by the real path.
- After this mend, the second case also reads "attached file no longer present", because the first item's file is gone once its outcome is final.
- No adapter of today can produce such a later item (see section 1.4). So no person reads either sentence in this situation, and FR-850 stays listed (section 6, question 3).

## 1. WHAT HAPPENS TODAY

### 1.1 Where work-folder files come from

- **An archive** (`scan.ts` `zipItems`, `:309-393`).
  - `dest = <workDir>/zip-N` (`:314`). `extractArchive` unpacks ALL entries first (`:330`).
  - Each entry is then yielded as its own item with key `<archive>!/<entry>` and one file at its unpacked path (`:375-387`). Sidecars and nested archives are not items (`:379`).
  - When the generator moves past the archive, its `finally` (`:389-392`) removes `dest` plainly.
- **Zotero Web** (`import/zotero-web.ts`).
  - `work = <workDir>/zotero-web` (`:1069`). Each attachment is downloaded into its own folder `work/<attachmentKey>/<safe name>` (about `:1160-1163`).
  - A compressed download is unpacked into `<name>.d/`. The `.zip` itself is removed in a `finally` (`:661-662`).
  - The adapter does not touch the files again after the `yield` (read `:1180-1330`). They go with the batch's work folder at the batch's end.
- **Zotero Local and Calibre** put only copies of their databases in the work folder (`zotero-local.ts:428`, `calibre.ts:210`). Their items' files lie in the person's own folders.
- **Folder, BibTeX, RIS and the other adapters** never write into the work folder.

### 1.2 What happens at an outcome today

The run loop (`run.ts:1215-1275`) asks the adapter for the next item. It calls `this.item()` (`:1237`) and records a non-null answer in `latest`. A null answer means the item was queued in the current group (only `create`, `:2062-2068`, for an item that is not an archive entry and not a located file).

The batch's end calls `cleanup()` (`:1338`, or `:1323` after a suspend), which removes the whole folder plainly (`:1050`). A lock calls `cleanupAtLock` (`:1027-1033`), whose `holdPlace` removes the folder plainly and at once.

| outcome (where it is decided) | its work-folder files today | when they should go |
|---|---|---|
| created, archive entry or located file (`createOneInner`, `:2249-2296`) | removed right after the store (`:2286`, FR-837) | as today |
| created, in a group (`flushInner`, `:2177-2201`) | removed right after the group's store (`:2201`, FR-837) | as today |
| merged (`mergeInner`, `:2429-2460`) | removed after the change (`:2456`, FR-837 R906) | as today |
| updated, zotero-back, zotero-conflict (`updateInner`) | removed after the change (`:2662`) | as today |
| unchanged, found inside `updateInner` before the change | removed before the early return (`:2554`, R910) | as today |
| **unchanged at the same version** (`item()`, `:1380-1387`, incl. `backfillOnly`, `:2481-2506`) | **stay to the batch's end.** A Zotero Web item at the same version can carry a download: an attachment whose part is not known, for example a file left out as unsupported in the earlier run, which `partsFor`, `:1644-1659`, does not keep | at the decision |
| **deleted-here** (`:1397`) | **stay to the batch's end** (a download whose part was not known) | at the decision |
| **duplicate, same file** (`:1894`, `:1930`) | **stay to the archive's end (entry) or the batch's end (download)**; the file IS a byte copy of a stored file | at the decision |
| **duplicate, same identifier, skip** (`:1931`) | **stay as above**; not necessarily a byte copy | at the decision |
| **duplicate by `recheck` at the group's store** (`:2130`, `:2134`, `:2136`) | **stay to the batch's end** | when the group's store has returned |
| **failed: no usable file and no reference metadata** (`:1897`) | **stay** (unsupported ones too) | at the decision |
| **failed: unreadable** (`:1365` has no files; `:1920` has files) | **stay** | at the decision |
| **failed: changed at revalidation** (`:2166`, `:2255`, `:2431`) | **stay** (if anything is still there) | at the decision, or at the group's return |
| **failed or refused in or before a change** (a merge or an update refused or throwing; a create refused: `itemError`, `:1491-1516`) | **stay** (pinned as intended by M2) | at the decision. The change has already rolled itself back (R26) |
| **refused group, then item by item** (`:2228-2240`) | stored ones go (`:2286`); failed ones **stay** | when the group's store has returned |
| **passed by on a resume** (`:1230-1233`; also the recovered branch `:1222-1229`) | **an archive entry stays to the archive's end**; it is a byte copy of what the earlier run stored | when it is passed by |
| yielded twice (`:1216-1219`) | untouched (the first yield's files may still be queued) | untouched (left alone on purpose) |
| cancelled: item in hand | if `item()` returns, as its outcome; if a read was given up, it throws (`itemError` rethrows, `:1493-1511`) and the folder goes at `cleanup` | as today on a throw |
| cancelled, paused, failed batch: items never reached | entries go at the archive's end, the rest at `cleanup`, plainly | as today (section 5) |
| locked | `holdPlace` removes the folder plainly at once | as today |

### 1.3 Timeline of one duplicate archive entry today (the FR-849 case)

1. t0: the archive is unpacked whole into `zip-N/`. The entry X is a byte copy of S, which this batch or an earlier one stored.
2. t1: X's turn. `prepareFiles` stats, realpaths, sniffs and hashes X (`:1782-1838`) and sets `fileOwners[X] = X.key`. `importItem` finds S by the hash and queues "duplicate" (`:1894`). Nothing is removed.
3. t2: Governance destroys S's original. `destroyRaw` covers only the library's files and returns its certificate. X is still readable under `.tmp`.
4. t3: the scan leaves the archive and `zipItems`' `finally` removes `zip-N/` with `fsp.rm` (`scan.ts:391`). Nothing is overwritten.

For a Zotero Web download, t3 is `cleanup()` at the batch's end (`run.ts:1050`).

### 1.4 Can two items name one work-folder file today? No (the FR-850 entry is right).

- **An archive:** each entry is one item with one file at its own unpacked path.
  - A second entry with the same name, compared without case, is refused before anything is written (`extract/zip.ts`, the `DUPLICATE_NAME_REASON` branch, about `:282`).
  - Link entries refuse the whole archive (`zip.ts:248`). Nested archives are skipped (`scan.ts:379`).
  - Each archive gets its own `zip-N` folder (`:314`, a counter).
- **Zotero Web:** one folder per attachment key. An attachment has one parent, and children are never top-level items (`zotero-web.ts`: `if (tree.parentOf(it)) continue`). An item yielded twice is caught by `seenKeys` (`run.ts:1216`) before it is processed.
- **Every other adapter's files** lie outside the work folder. Two BibTeX references naming the same file are pinned by `refman.test.ts:1152-1166` ("two references linking the same file"). That file is the person's own and is never removed.
- **A folder batch** cannot name a file in the work folder of a batch whose id is new (`inLibrary`, R362 c).

## 2. THE DESIGN

### In words

When an item's outcome is final, its own files that lie in the batch's work folder go, whatever the outcome. This is the same call FR-837 makes after a store (`dropStoredCopies`): overwritten when a destruction is in progress in the project, unlinked otherwise, and only regular files whose real path lies inside the work folder. The moment an outcome is final is when `item()` returns an entry, or, for a queued item, when its group's store has returned. One guard is added: a file that another item of the run owns (`fileOwners`) is never removed. Nothing is added to the registry or the helper. No sentence changes.

### `packages/library/src/import/bulk/run.ts` (the only product file)

**(a) New private method `dropItemCopies(item: ScanItem): Promise<void>`**, next to `dropStored` (`:2300`). Never throws. Steps:
1. If `this.workDir` is null, return. A batch with no work folder has nothing in it, and this spares a folder batch any extra system calls.
2. For each `f` of `item.files`, collect `f.path` unless one of these holds:
   - `fsp.realpath(f.path)` fails: skip it.
   - `this.fileOwners.get(real)` is set to a key other than `item.key`: skip it (the guard).
3. `await dropStoredCopies({ root: repoLibrary(this.repo).root, projectId: this.projectId, work: this.workDir, paths })`. The helper keeps every existing check: the work folder must lie inside `.tmp`, the file's real path must lie inside the work folder, it must be a regular file by `lstat`, it is shredded when `destroyingIn` holds, a failed overwrite falls back to `rm`, and nothing throws.

**(b) The run loop, `run.ts:1237`.** Right after `const entry = await this.item(item, dedupe, watchdog);` add `if (entry) await this.dropItemCopies(item);`.
- A non-null entry is a final outcome: stored, merged, updated, unchanged, duplicate, deleted-here, failed, gone.
- A null entry is a queued item, which (c) handles.
- A throw is a batch-stopping condition. Every read that was given up ends in a throw (`stopCondition` and `itemError`, `:1410-1418`, `:1491-1511`). So a file whose read may still be in flight is never removed here. It goes with the folder at `cleanup`, as today.

**(c) `flush()`, `run.ts:2102-2104`.** It becomes `async`:
1. `const queued = this.group;`
2. `await serialStore(this.repo, this.projectId, () => this.flushInner());`
3. `for (const q of queued) await this.dropItemCopies(q.item);`

When `flushInner` returns normally, every queued item has its final outcome: stored, duplicate or merged by `recheck`, failed at revalidation, or created or failed item by item. If it throws, nothing is removed (the same reason as in (b)). The drop runs outside the store turn, so a shred never holds up the project's store queue.

**(d) The resume branch, `run.ts:1230-1233`.** Before `continue`, add `await this.dropItemCopies(item);`.
- This covers an item passed by because the batch's journal already has its line, including the recovered branch. Its re-unpacked archive entry is a byte copy of what the earlier run stored.
- Nothing in this run owns it. Its key was never processed here: `seenKeys` makes a second yield take the branch at `:1216`, not this one.

**Deliberately left as they are:**
- The five FR-837 calls (`:2201`, `:2286`, `:2456`, `:2554`, `:2662`) are not removed or reordered, even though (b) and (c) would also cover them. They run earlier (before OCR is queued and before viewing copies start), they have been through three reviews, and calling the helper again on a missing path does nothing (`realpath` fails, `continue`).
- `stored-copies.ts`. Its name says "stored". The module comment gains no sentence, because the call site's own comment explains it.
- `destroy-jobs.ts`: no counter and no new export (see open question 4).
- `zipItems`' `finally` and `cleanup()`: still plain removals. What reaches them now is only:
  - items the run never reached (a cancel, a pause, a stop);
  - files that are not items' files: sidecars (read beside an entry by `findSidecars`; another entry's resolution may read the same one), unsupported entries skipped by `sniff`, a Zotero `.d/` folder's other entries, the database copies.
- Overwriting those at every batch's end would overwrite gigabytes of an interrupted import, which R896 point 5 refuses for the sweeps.
- An item yielded twice (`:1216`): its first yield may still sit in the group.
- The dry run (`:3235-3393`): it has its own folder, which it removes before it returns.
- Unsupported, outside and in-library files are dropped from an item's inputs but are still in `item.files`.
  - (a) does reach the unsupported ones that lie in the work folder. They are the item's own and nothing reads them, so removing them costs nothing.
  - The outside and in-library ones are outside the work folder, so the helper never touches them.

## 3. WHAT EACH BAD MOMENT DOES

- **Crash between the decision and the drop.** The copy stays in `.tmp/batch-<id>/`. The next start's sweep removes it plainly through `removeStaleEntry` (`destroy-jobs.ts:314-317`), as today. The journal line (pending) is lost, so a resume decides the item again from a fresh copy. No library change was made: a duplicate or failure writes only its journal line, inside the next change. R26 is untouched, because removing a work copy under `.tmp` is not a library change. This is the FR-837 precedent: `dropStoredCopies` is not audited.
- **Crash during a shred.** A part-zeroed file is left. The sweep removes it plainly. The same as FR-837.
- **Crash after the drop and before the journal line is written.** A resume re-unpacks the item and decides it again, with the same outcome. The work folder is new.
- **Lock at any step.**
  - If `item()` is running, it throws `ProjectLockedError`, so there is no drop.
  - If a drop is running, `holdPlace` removes the folder at the same moment. The helper's `realpath`, `open` or `rm` then fails on a missing path and is caught (`rm` is given `force`), so nothing throws.
  - The place holder is an empty FILE. `realpath(work)` succeeds and `within(tmp, work)` holds, but every item path fails `realpath`, so nothing is touched.
- **A destruction arriving.**
  - **Before the item's decision, and still in progress at the drop:** `destroyingIn` is true and the copy is overwritten.
  - **Before the item's decision, and already returned at the drop:** the copy is unlinked plainly, at the item's turn instead of at the archive's end. This residual is known and bounded: it lasts from the destruction's return until the scan reaches that item, and it is the same window every unreached entry has, stored ones included. Open question 4 offers to make that unlink an overwrite.
  - **During the drop:** Ruling A of R904 applies. The decision to overwrite is taken per file, at the moment that file's removal starts.
  - **After the drop:** the copy is already gone. It was unlinked before the destruction's change went through, which is outside R896 point 2.
- **A destruction of S that leaves X counted as a duplicate (Q2, batch map).** X is a duplicate. Its copy goes at once, overwritten if the destruction is still in progress.
- **A destruction of S where the index forgets it.** X is created again as a new source. Its copy goes through the FR-837 path.
- **A failure to overwrite.** `shredPath` throws, and the helper falls back to `rm` (pinned by FB1).
- **A failure to remove.** The helper swallows it. The file waits for `zipItems`' `finally` or `cleanup`, plainly, as today. The batch's counts do not change (test N7).
- **Two at once.**
  - **Two items naming one work file (unreachable today):** the guard keeps a file another item owns. A queued owner's store is not broken (test N6). The later item reads "same file as another item in this batch", as today.
  - **Two batches:** each has its own folder, and the helper never leaves `work`.
  - **A batch and a destruction:** see above.
  - **Two destructions:** `destroyingIn` asks about any destruction in the project.
  - **A drop and the archive's own `finally` racing:** impossible. The `finally` runs only when the generator is resumed or returned, which happens after the loop body (and so after the drop) has finished.
- **Cancel.** The item in hand: if `item()` returns, its reads have ended and the drop follows. If a read was given up, `item()` throws and there is no drop. The group stored after a cancel (`:1335`): if it returns, its items' files go. If it throws, `.catch(() => {})` then `cleanup`.
- **A file still read by something.** After a final outcome nothing reads the item's files:
  - the adapter does not touch them after the `yield` (`scan.ts:387-388`; `zotero-web.ts:1180-1330`);
  - OCR and viewing copies read the stored assets;
  - a change that was refused or threw has rolled back before the error reaches `item()`;
  - a read that was given up always ends in a throw, never in an entry.

## 4. TESTS FIRST

All new tests go in a new file, `packages/library/src/import/bulk/fr849-bulk-unstored.test.ts`. It uses the patterns of `fr837-bulk-copies.test.ts`: the `archiveOf` synthetic archive with `seen.afterEach`, which records which unpacked files exist when the engine asks for the next item; `holdDestruction`; hard links taken beforehand; `FakeZotero`. Each test is written first and fails on 908fe52 by assertion.

| test | sets up | asserts | catches if removed |
|---|---|---|---|
| **N1. a duplicate of an earlier entry (same bytes) is gone when the engine asks for the next entry** | archive [a.pdf, b.pdf with the same bytes as a, c.pdf] | `counts.duplicates === 1`; `afterEach[1]` (after b) = `{a: false, b: false, c: true}`; the project holds one source with a's bytes | (b), the loop's drop |
| **N2. a duplicate by DOI with `duplicates: "skip"`** | an existing source with the DOI; archive [x.pdf (that DOI), next.pdf] | duplicates 1; x's unpacked file is gone, next.pdf is still there; the existing source is unchanged (no asset) | (b) |
| **N3. the FR-849 case, a duplicate while a destruction of its stored twin is in progress** | archive [a.pdf, b.pdf (same bytes)]; at b's `before` hook, a destruction of a's original is begun and held before its change; a hard link to b's unpacked file is taken | b reads "duplicate"; the hard link reads zeros over its full length; after the destruction is released and has returned, no file under `.tmp` holds a's mark | (b); with (b) present and the helper replaced by a plain `rm`, the zeros assertion fails |
| **M2 (changed). a merge whose change is refused: the entry's unpacked file is gone** | as today | `counts` `{merged: 0, failed: 1}`; `afterEach` = `[{ "merged.pdf": false }]` (today: `true`) | (b), through `itemError` |
| **N4. an entry whose resolution throws an unexpected error (a mocked metadata reader) is failed with its cause; its unpacked file is gone** | archive [bad.pdf, next.pdf]; the metadata read for bad.pdf rejects with a `TypeError` | `failed: 1`; the report's reason is `failedReason(...)`'s words, unchanged; bad.pdf is gone, next.pdf is still there | (b) |
| **N5. a Zotero Web item that becomes a duplicate at its group's store (recheck) has its download gone when the group's store has returned** | `FakeZotero`, two items; between the yields, a source holding item 2's bytes is stored in the project by another writer (so `othersStored`); a later located photo holds the run at its own store | at the hold: item 2's folder `zotero-web/<att2>/` holds no file; `duplicates: 1` | (c), the flush's drop |
| **N5b. a group refused as a whole, then item by item, one item refused** | governance changed after the first item is queued so that item 2's capture method is refused | at the hold, the refused item's download is gone and the stored one's is gone too | (c) |
| **N6. the guard: two items of one batch naming one work-folder file; the first is queued, the second has no reference metadata** | synthetic adapter (keys without `!/`, so the first is queued) writes `w/one.pdf` under the work folder, then yields item 1 and item 2 both naming it | item 2 `failed`, its note reads "same file as another item in this batch"; item 1 is created with one original whose bytes equal one.pdf's; `counts.failed === 1` | the owner check in (a): without it item 1's revalidation fails ("attached file changed during import") |
| **N7. removals that fail (EACCES) for duplicates and failures do not change the batch's answer** | as N1 plus a failed entry, run twice, once with `fsHooks` making `rm` fail for `zip-*/*` | the same state and counts in both runs; nothing unhandled (`listenUnhandled`) | a drop that lets an error out (if (a) loses its use of the helper's never-throw) |
| **N8. a Zotero Web item at the same version whose earlier download was not stored (unsupported type) is "unchanged"; its new download is gone while the run is held at a later item's store** | run 1 imports an item whose attachment is of an unsupported type (metadata-only, note "attached file type not supported"); run 2 (nothing changed in Zotero) plus a later located photo | run 2 downloads the attachment again (one request); at the hold, `zotero-web/<att>/` holds no file; `unchanged: 1` | (b) on the `item()` top path (`:1386`) |
| **N9. a resumed archive batch: an entry passed by (its line in the journal) has its re-unpacked copy gone when the engine asks for the next entry** | archive [a, b, c]; the batch is paused after a (`handle.pause()` in a's `afterEach`), then resumed with the same adapter | in the resumed run: `afterEach` for a = `{a: false, ...}`; the counts as before the mend | (d) |
| **N10. a person's own file never: a folder batch (holding an archive, so that a work folder exists) whose folder file is a duplicate of an entry, and a folder file that fails as unreadable** | run twice, plainly and with a destruction of another source held | both of the person's files still exist, byte-identical, with the same inode | the helper's `within` check at the new call sites. It fails if (a) is written with a plain `rm` |

The line `if (!this.workDir) return` in (a) saves only work. No behaviour test can catch its removal, because the helper's own `catch` then returns. It stays as a cost line, and the report should say so rather than invent a test.

## 5. WHAT DOES NOT CHANGE

- **No sentence changes.** The journal reasons ("The same file is already in the project.", "A source with the same DOI or ISBN is already in the project.", every `failed` reason, every file note) and the counts stay as they are.
  - Pinned by `bulk.test.ts` (duplicate counts and reasons) and `refman.test.ts:1152-1166` (the sameFile note for files outside the work folder).
- **Outcomes do not change.** A duplicate is still a duplicate; Q2 is not touched. Pinned by `bulk.test.ts`'s dedupe tests and N1 to N3.
- **FR-837's stored-copy removal**, its overwrite during a destruction, and its guards stay as they are:
  - A1, A2, E1-E3, D1, Z1, M1, M3, U1, F1, UN1, UN2, FB1, OWN1, OWN2, MO1 in `fr837-bulk-copies.test.ts`;
  - U1, H1-H3 in `fr837-working-copies.test.ts`;
  - the capture's tests in `fr837-capture-copies.test.ts` (`link-capture.ts` is not touched).
- **The sweeps and the registry.** S1-S5 and N1 of `fr837-working-copies.test.ts`; FR-834's tests (`fr834-destroy-ends-jobs`, `fr834-review-fix`).
- **The lock.** The folder is still removed at once and its place held. Pinned by `fr825-bulk-lock.test.ts`.
- **Plain removal at the archive's end and the batch's end** (`scan.ts:391`, `run.ts:1050`), and a removed folder at the end. Pinned by the `bulk.test.ts` checks that no `batch-` folder is left (`:180`, `:247`, `:407`) and by `disk-full.test.ts:494-522`.
- **Cancel, pause and resume semantics.** Pinned by `bulk-abandon.test.ts` and `cancel-saved.test.ts`.
- **The one existing test that changes is M2.** It pinned the gap FR-849 closes. Open question 1.

## 6. OPEN QUESTIONS

1. **M2 pins the gap ("kept, as before FR-837").**
   - (a) Change its expectation to "gone" and its title to say so.
   - (b) Keep M2 and exempt refused merges from the mend, which would leave the widened half of FR-849 open.
   - **Recommend (a).** R911 point 4 widened FR-849 to exactly this case.
2. **Q2: a file this batch stored and then destroyed still counts as a duplicate in the batch's own map; the index forgets it.**
   - (a) Leave it, and list the disagreement as a new entry. The copy is removed by this mend either way, and the reason the person reads ("The same file is already in the project.") is merely stale.
   - (b) Make the batch map agree with the index (`dedupe.add` skips destroyed assets, or `bySha` checks the asset's status). The same batch would then import the just-destroyed file again as a new source, which changes an outcome and the report.
   - (c) Ask the owner which one a researcher expects.
   - **Recommend (a).** It is a separate behaviour change and does not belong in this mend.
3. **FR-850.**
   - (a) It stays listed and is not built. Its entry is widened: since FR-849, the later item also reads "attached file no longer present" when the first item was a duplicate or a failure.
   - (b) Build it with FR-849: a map of owners by the path as named, checked before the `stat` in `prepareFiles`. That is about 4 lines and one test with a synthetic adapter.
   - **Recommend (a).** No adapter can produce the case (section 1.4), so no person reads the wrong reason. The fix belongs to the first adapter that can. Building it here adds a path check to every file of every batch for a case nobody meets.
4. **The residual window: an entry waiting for its turn that is a byte copy of a file destroyed meanwhile.** At its turn it is unlinked plainly if the destruction has already returned.
   - (a) List it as a new entry and do not build it.
   - (b) Build a count of destructions begun per project in `destroy-jobs.ts` (`beginDestruction` increments it; a new export `destructionsBegun(root, projectId)`). The run records the count when it makes its work folder. The drop overwrites when `destroyingIn` holds OR the count has moved. That is about 8 lines, one test, and one optional field in `dropStoredCopies`.
   - (c) Overwrite every duplicate's copy always.
   - **Recommend (a)** under this lens. The window is bounded (until the scan reaches the item) and shared with entries that will be stored. (b) touches the registry, which R896 point 3 chose not to touch. (c) costs a full write of every duplicate of a re-imported archive.
5. **Scope of (d): an entry passed by on a resume.**
   - (a) Include it. It is one call, and the copy is a byte copy of a stored file.
   - (b) Leave it and list it.
   - **Recommend (a).**
6. **Process.** FR-849 is FULL process: an adversarial review after the build, then a second look. FR-850 stays listed, on the lighter process. No new sentence is needed, so the owner has nothing to approve unless question 2 is answered (b) or (c).
