# FR-849 with FR-850: the design to build (judged from two)

Read from the checkout `.claude/worktrees/fr-837` (branch `fr-837-working-copies`, 908fe52). Read only: nothing was run, built or changed there. Paths are under `packages/library/src/` unless they say otherwise. Every line number below was read by me in that checkout.

The two designs judged: `design-FR849-small.md` ("small") and `design-FR849-worst.md` ("worst"). The design to build is **small's, mended**, with four pieces grafted from worst. FR-850 stays listed, with its entry widened.

## 0. The questions that had to be settled first

**Q1. Is "duplicate" final when it is taken? Yes.**
- In `importItem` it is decided by the first file's hash (`import/bulk/run.ts:1888-1895`) and by a certain match (`:1929-1931`). When the match is a queued placeholder, the group is stored first and the lookup is made again (`:1890-1893`, `:1924-1928`), so the match is always a stored source.
- At the group's store, `recheck` (`:2127-2140`, called at `:2148-2158`) can turn a QUEUED item into a duplicate or a merge. Nothing turns a duplicate back into a store: the item leaves the group (`:2153`, not pushed to `still`).
- After the decision the item is never processed again in the run (`passes`, `:865-867`; `seenKeys`, `:1216`). A resume tries again only a `failed` line without a source (`:941`).
- Its journal line is pending in memory (`queue`, `:1613-1617`) until the next store or checkpoint. After a crash a resume unpacks or downloads afresh into a fresh folder (`ensureWorkDir`, `:1012-1015`, removes and remakes it) and decides again.
- So nothing in the run reads a duplicate's work-folder file after its decision.

**Q2. Does a destroyed file still count for the duplicate check? The two places disagree.**
- The index: no. `indexSource` leaves a destroyed asset's hash out (`index/db.ts:412-417`: "a re-import is not 'already here'").
- The batch's own map: yes. `BatchDedupe.add` (`import/bulk/dedupe.ts:159-161`) maps every original's hash whatever its status; `bySha`/`storedBySha` (`:55-68`) trust it whenever the SOURCE exists (`alive`, `:44-46`).
- So a file this batch stored and that was destroyed while the batch runs still makes a later identical item a "duplicate" ("The same file is already in the project."); in a new batch the same item is imported again.
- Zotero Web's `fileKnown` (`:1670-1681`, through `hasAssetEntry`, `:1684-1693`, "any status") does not download again a known file that was destroyed. That is on purpose (Z4) and brings no new copy.
- For FR-849 the answer does not matter once the mend is built: the copy goes at the decision either way. Whether the map should follow the index is a separate behaviour question (question 3).

**Q3. What does a later item naming the same work-folder file read?**
- If the first item was stored: "attached file no longer present" (`ENGINE_FILE_NOTES.vanished`, `:167`), because FR-837 removed the file and the later `stat` (`:1787-1791`) finds nothing.
- If the first item was NOT stored (duplicate, failed): today "same file as another item in this batch" (`sameFile`, `:168`, through `fileOwners`, `:1806-1810`, set at `:1817`). After this mend, also "attached file no longer present".
- No adapter of today can produce such a later item (below). No person reads either sentence in this situation.

**Can two items name one work-folder file today? No. The FR-850 entry is right.** I checked every adapter that writes under the batch's work folder.
- Archive (`import/bulk/scan.ts:309-393`): one item per entry with one file at its own unpacked path (`:371-386`); sidecars (`.bib .ris .json .opf`, `sidecar.ts:14`) and nested archives are not items (`:379`); two entries with one name are refused before writing (`extract/zip.ts:282`, `DUPLICATE_NAME_REASON`); a link entry refuses the whole archive (`zip.ts:248`); files are written `wx` (`:160`, `:317`); each archive gets its own `zip-<n>` (`scan.ts:314`).
- Zotero Web: one folder per attachment key (`import/zotero-web.ts:1169-1171`); children are never top-level items (`:1125`); an item yielded twice is caught by `seenKeys` (`run.ts:1216`).
- Zotero Local and Calibre put only database copies in the work folder (`zotero-local.ts:428`, `calibre.ts:210`). Folder, BibTeX, RIS and the rest never write there; their files are the person's own. A reference cannot name a file in the new batch's folder: its id is new and random.
- Two references naming one FOLDER file read "same file as another item in this batch" (`import/refman.test.ts:1152`). That case is reachable and is the person's own file, never removed.

**Is FR-850 built with FR-849? No: it stays listed, and its entry is widened** (question 2). Ruling R909 3 withdrew its build and the entry says "mend when an adapter can". No adapter can. Building it (worst's `goneOwners`) changes what a person reads in a case that IS reachable (attack W4 below).

## A. WHAT HAPPENS TODAY (verified)

### A1. Where the files come from
- An archive is unpacked WHOLE into `.tmp/batch-<id>/zip-<n>/` before its first entry is yielded (`scan.ts:314`, `:321-360`). The entries are yielded one by one. When the generator moves past the archive (or is returned at a break), its `finally` removes `zip-<n>` with a plain `fsp.rm` (`:387-391`).
- Zotero Web downloads into `.tmp/batch-<id>/zotero-web/<attKey>/<name>` (`zotero-web.ts:1169-1171`), before the item is yielded (`:1264`). The adapter does not touch the file again. It goes with `cleanup()` (`run.ts:1037-1051`) at the batch's end (`:1338`) or a suspend (`:1323`).
- An attachment whose part is not kept in the journal (an unsupported file, a part whose entry an undo removed; `partsFor`, `:1644-1659`) is downloaded again on every run (`knownFile`, `zotero-web.ts:1158`), even when the item is then found "unchanged" at the same version.
- A lock removes the whole folder at once and holds its place with an empty file (`cleanupAtLock`, `run.ts:1027-1033`).
- A crash leaves `batch-<id>`; the next start's sweep removes it plainly (`removeStaleEntry`, `destroy-jobs.ts:314-317`; only set-aside names are overwritten).

### A2. Every outcome: when its work-folder files go today, and when they should

| outcome | decided at | today | under this design |
|---|---|---|---|
| created at once (archive entry, located file) | `createOneInner` `:2249-2293` | right after the store (`:2286`, FR-837) | unchanged |
| created in a group | `flushInner` `:2177-2201` | right after the store (`:2201`) | unchanged |
| merged | `mergeInner` `:2429-2460` | after the change (`:2456`) | unchanged |
| updated, back in Zotero, conflict | `updateInner` | after the change (`:2662`) | unchanged |
| unchanged, found inside the update | `:2552-2555` | before the early return (`:2554`, R910) | unchanged |
| **unchanged at the same version** (incl. `backfillOnly`) | `item()` `:1381-1386` | a download of a part not kept stays to the batch's end | at the decision |
| **deleted here** | `:1397` | a download of a part not known stays to the batch's end | at the decision |
| **duplicate, same file** | `:1894`, `:1930` | archive's end (entry) or batch's end (download); a byte copy of a stored file | at the decision |
| **duplicate, same DOI/ISBN, skip** | `:1931` | as above | at the decision |
| **duplicate or merge at the recheck** | `:2130`, `:2134`, `:2136`, `:2138` | duplicate: batch's end; merge: after the change | duplicate: when the group's store has returned |
| **failed: no usable file, no reference metadata** (incl. unsupported) | `:1897` | stays | at the decision |
| **failed: unreadable** | `:1365` (no files), `:1920` (files) | stays | at the decision |
| **failed: changed at revalidation** | `:2166`, `:2255`, `:2431` | whatever is left stays | at the decision, or when the group's store has returned |
| **failed or refused in or before a change** (merge, update, create; `itemError` `:1491-1516`) | via `:1403`, `:2237` | stays (pinned by M2) | at the decision (the change rolled itself back, R26) |
| **refused group, then item by item** | `:2228-2240` | stored ones go (`:2286`), failed ones stay | when the group's store has returned |
| gone (Zotero) | `:1363` | no files (`zotero-web.ts:1302`) | unchanged |
| **passed by on a resume** (incl. the recovered branch `:1222-1229`) | `:1230-1233` | a re-unpacked entry, a byte copy of what the earlier run stored, stays to the archive's end | when passed by |
| yielded twice | `:1216-1219` | untouched | untouched (its first yield may still be queued) |
| cancelled: the item yielded but not asked (`:1234`) | — | archive's end or `cleanup` | unchanged (residual, question 4) |
| a stop (lock, full disk, recovery pending, folder not answering, closing cut, cancel's AbortError) | rethrown, `:1494-1510`, `:2219-2227` | archive's end or `cleanup`; the lock at once | unchanged |
| a lost group (below) | `:2152` throwing | `cleanup` | unchanged (listed, question 6) |
| crash | — | next start's sweep, plainly | unchanged (R896 5) |

**Found on the way (worst's finding, confirmed by reading):** `flushInner` empties `this.group` (`:2146`) before the recheck loop. A merge decided there (`:2138`) whose change is refused throws (`changeSource` does not catch, `:2716`), so the loop ends: the group's remaining items get no line and are not stored in this run, and the error reaches whoever called `flush` (when that is `importItem` for another item, that item reads `failed` with the merge's reason). Not a copy fault; listed (question 6).

### A3. The FR-849 timeline today
1. The archive is unpacked whole. Entry X is a byte copy of S, which this batch or an earlier one stored.
2. X's turn: `prepareFiles` claims X (`:1817`) and hashes it; `importItem` queues "duplicate" (`:1894`). Nothing is removed.
3. Governance destroys S. The destruction knows nothing of the batch folder and returns its certificate. X is still readable.
4. The scan leaves the archive; `zipItems`' `finally` removes `zip-<n>` plainly. For a download, `cleanup()` at the batch's end.

## B. THE ATTACKS

### B1. Claims checked against the code

Small:
- Correct: every outcome row, the line numbers of the run loop, `flushInner`, `recheck`, `createOneInner`, `mergeInner`, `updateInner`, `itemError`, `stopCondition`, `cleanup`, `cleanupAtLock`; Q2's two places; the place holder is an empty file; the download on the "unchanged at the same version" path (confirmed: `knownFile` downloads a part not kept, `zotero-web.ts:1158-1186`); flush has no caller but its own (`flushInner` only from `:2103`), and `checkpoint` (`:1067`) also stores through `flush`, so (c) covers it.
- Slightly off: `fileKnown` is `:1670-1681`, not `:1675-1686`; the download is `:1168-1171`, not `:1160-1163`; `extractArchive` is called at about `:342`, not `:330`. No conclusion depends on them.

Worst:
- Correct: Q1, Q2, the line numbers of the loop and `flushInner`, `sourceFolderOutstanding` (`fs/source-stop.ts:489`) and `sourceReadsOutstandingUnder` (`:496`) exist as described; the lost group.
- **False:** "unchanged (early, version equal): no file claimed (no download)". There can be a download (above). Its design leaves that download to the batch's end, and also a deleted-here item's download, and every file an item names but never claimed (an unsupported entry, `:1813-1815`; a vanished one).
- **False:** "O1 catches the owner check in settle (C3)". A claim always has `fileOwners.get(real) === key` (`fileOwners.set` runs only when the owner is unset or the same, `:1806-1817`). C3's filter is always true for claims; removing it changes nothing and O1 still passes.
- **Overstated:** step F ("cleanup overwrites during a destruction") does not reach unreached archive entries: a `break` returns the generator, whose `finally` removes `zip-<n>` plainly before `cleanup` runs (`scan.ts:387-391`). F reaches only a cancel's yielded download and the files of a stop.

### B2. Attacks on small

**S1. A person's file on a dead network drive hangs the batch (succeeds, as a liveness fault).**
1. A Zotero Local or folder batch with an archive in it, so `workDir` is set.
2. An item from a person's folder on a network share that stopped answering fails ("attached file no longer present": `stat` gave up and answered null) or is a duplicate.
3. (b) calls `fsp.realpath(f.path)` on the person's path, outside `this.read` (`run.ts:1430`), so nothing can give it up; then the helper calls `realpath` again.
4. A hung `realpath` holds the loop: a cancel or a lock cannot end the batch.
Small's design passes every file of every final item to `realpath`. FR-837's own call sites already pass a person's files to the helper (R912 3 says so), but only for stored items. **Mend:** a lexical filter first: only a path that lies, by its own spelling, inside `this.workDir` reaches any system call. Adapters name work files by `ctx.workDir()`'s own string (`run.ts:1180`), so nothing is lost. The helper's real-path checks still follow.

**S2. A file still read when it is removed (fails).**
- A final entry is returned only when every read of the item has ended: every read given up becomes a throw (`stopCondition`, `:1413-1418`; `itemError` rethrows each stop, `:1494-1510`; `flushInner` rethrows them, `:2219-2227`). Viewing copies and OCR read the stored asset (they start after `dropStored` today, `:2201-2213`, `:2286-2291`). A change that was refused or threw has rolled back before the error reaches `item()`.
- A read given up in an EARLIER run of the same batch can still be outstanding on the same Zotero Web path (`zotero-web/<att>/` is the same name in every run). It reads the old, already unlinked file, and the item's own `Run.notAnswering` stops the batch first; but the early "unchanged" and "deleted here" paths never call `prepareFiles`. **Graft (worst C3):** skip a path when `sourceFolderOutstanding(path)` holds. Cheap, and testable with `noteAbandonedRead`.

**S3. A queued item's file removed under it (fails).** Two items naming one work file: the guard keeps a file another item owns. Unreachable today; the synthetic test N6 pins it.

**S4. The drop in `flush()` before the store, by mistake of order (a mutation, not the design).** Would make the queued items fail revalidation ("changed"). Pinned by T7's second assertion.

**S5. A lock during the drop (fails).** `holdPlace` removes the folder and leaves an empty file at its name. The helper's `realpath` of `work` succeeds (a file), `within(tmp, work)` holds, every item path fails with ENOTDIR and is skipped; an `rm` or an open in flight fails and is caught; a shred in flight writes zeros into an unlinked file and ends. **Graft (worst C4):** return at once when `cutAtLock` is set, to make no system call on the held place at all.

**S6. A destruction arriving at each moment (fails for the rule; leaves a known residual).**
- In progress at the drop: overwritten (`destroyingIn`, Ruling A).
- Between the helper's `destroyingIn` and its `rm`: unlinked, within milliseconds (Ruling A, accepted).
- Returned BEFORE the item's turn while its entry waited in `zip-<n>`: the copy is readable from the return until the item's turn, then unlinked plainly. **Succeeds as a residual, not made worse:** every unreached entry has this window today, the ones that will be stored included (R896 1 describes the whole-archive unpack; no ruling closes it). Bounded by the scan reaching the entry (or the archive's end after a cancel). It must be listed (question 4).
- After the drop: nothing left.

**S7. A crash between the decision and the drop, during a shred, or after the drop before the journal line (fails).** No library change is involved (a work copy under `.tmp` is not a library change; FR-837's helper is not audited either). The copy, or a part-zeroed copy, is removed plainly at the next start. A resume decides again from a fresh copy. R26 untouched.

**S8. Two batches, or a batch and a capture (fails).** Each run removes only inside its own `batch-<id>`; the helper checks the real path against that folder.

**S9. A link where a file was (fails).** Another program replaces a work file with a link to a person's file: `realpath` leaves the work folder, so it is skipped; only a plain removal of the link follows at the end. The gap between the helper's check and its open is FR-851's (listed).

**S10. A failure to overwrite or remove (fails).** The helper falls back to `rm` (FB1), then swallows; the file waits for the archive's end or `cleanup` as today.

### B3. Attacks on worst

**W1. Downloads left without bound by its design (succeeds, as a gap).** An "unchanged at the same version" item downloads again an attachment whose part was not kept; `settle` finds no claim (`prepareFiles` was never called) and the download stays to the batch's end. The same for a deleted-here item's download and for files an item names but never claims (unsupported, vanished). Not a person's file, not a destroyed copy in the usual case, but outside "an item's own files go when its line is final".

**W2. A vacuous guard (succeeds, as a test gap).** C3's `fileOwners.get(real) === key` is always true for a claim, so the mutation it names survives O1.

**W3. A shred inside the store turn (succeeds, as a cost).** Settles at D2, D3, D5 run inside `flushInner`, inside the project's store queue, so a long overwrite during a destruction holds every other writer of the project. Small's drop runs after `serialStore` returns.

**W4. A changed reading in a reachable case (succeeds).** `settle` records `goneOwners` for EVERY claim, also a person's folder file that is not removed, and B1 checks it BEFORE the `stat` and the outside check.
1. A BibTeX batch: references A and B name one folder file F. A is stored (F claimed, recorded in `goneOwners`).
2. The person deletes F, or F lies in a folder whose approval differs, before B's turn.
3. Today B reads "attached file no longer present" (or the outside note). Under worst it reads "same file as another item in this batch".
Existing sentences only, but what a person reads changes in a case people meet.

**W5. `cleanup` overwrites the whole folder during a destruction (step F) (partly succeeds).** It walks with `shredPath`, which stops at the first failure (`fs/shred.ts:48-64`), then removes plainly, so nothing is left readable; but its reach is small (B1 above), its cost is a full write of whatever an interrupted batch left (the thing R896 5 refuses for the sweeps), and it would write while a late unpacking may still be answering (R729 N2). Not taken; listed as an option (question 4).

**W6. Crash, lock, two batches, a link, a person's file (fail).** Worst's settle goes through the same helper with the same checks; these attacks end as in S5 to S10.

### B4. Verdict
Neither design lets a person's file be removed or overwritten, removes a file still read, or touches a governed change. Small covers every final outcome with three call sites and no new state; its faults are S1 (liveness) and two missing guards (S2, S5). Worst adds state (`claims`, `goneOwners`), misses the unclaimed downloads (W1), carries a vacuous guard (W2), shreds inside the store turn (W3) and changes a reachable reading (W4). **Small wins.** Grafted from worst: the outstanding-read guard, the lock's early return, its test ideas D4 (no blanket overwrite), P1's Zotero Local twin, V1 (a link swapped in), X1 (overwrite fails) and L1 (lock), and the test file (the existing one).

## C. THE FINAL DESIGN

### In words
When an item's outcome is final, its own files that lie in the batch's work folder go at once, whatever the outcome, through FR-837's helper (`dropStoredCopies`): overwritten when a destruction is in progress in the project, unlinked otherwise, only regular files whose real path lies in the run's own work folder, never throwing. An outcome is final when `item()` returns an entry, when the group's store has returned (for queued items), or when a resumed batch passes an item by. A file is skipped when its path does not lie, by spelling, in the work folder; when another item of the run owns it; when an abandoned read is still outstanding in its folder; or when the lock has taken the folder. No registry change, no helper change, no library change, no new sentence.

### `packages/library/src/import/bulk/run.ts` (the only product file)

**(a) A new private method `dropItemCopies(files: readonly { path: string }[], key: string): Promise<void>`**, beside `dropStored` (`:2300`). Never throws. Steps, in order:
1. If `this.workDir` is null or `this.cutAtLock` is set, return.
2. Collect the paths `p = resolve(f.path)` for which all hold, checked in this order, with no system call before the third:
   - `within(this.workDir, p)` (lexical; `fs/inside-library.ts:26`);
   - not `sourceFolderOutstanding(p)` (`fs/source-stop.ts:489`);
   - `fsp.realpath(p)` succeeds (else skip), and `this.fileOwners.get(real)` is unset or equals `key`.
3. If none is left, return. Else `await dropStoredCopies({ root: repoLibrary(this.repo).root, projectId: this.projectId, work: this.workDir, paths })`. The helper keeps all its checks (`stored-copies.ts`: `.tmp` and the work folder by real path, `within(work, real)`, `lstat().isFile()`, `shredPath` when `destroyingIn`, `rm` on failure, nothing thrown).
4. Wrap steps 1-3 in `try`/`catch` that swallows (the realpath loop is outside the helper's own `catch`).

**(b) The run loop, `:1237-1238`.** After `if (entry) this.latest.set(entry.key, entry);` add `if (entry) await this.dropItemCopies(item.files, item.key);`. A null entry is a queued item ((c) takes it). A throw is a stop and leaves the loop: nothing is removed (the folder goes at the archive's end or at `cleanup`, as today).

**(c) `flush()`, `:2102-2104`.** It becomes `async`: `const queued = this.group;` then `await serialStore(this.repo, this.projectId, () => this.flushInner());` then `for (const q of queued) await this.dropItemCopies(q.item.files, q.item.key);`. On a normal return every queued item has its final line (stored, duplicate or merged at the recheck, failed at revalidation, created or failed item by item). On a throw nothing is removed. The drop runs outside the project's store turn.

**(d) The resume branch, `:1230-1233`.** Before `continue`, `await this.dropItemCopies(item.files, item.key);`. The item's line is in the journal; nothing of this run has read its files (a second yield takes `:1216` first).

**(e) `dropStored`, `:2300-2303`** (question 5): it passes only the inputs whose resolved path lies lexically inside `this.workDir`, so that FR-837's five sites, too, make no system call on a person's file. One line. The helper is unchanged.

**Left as they are, on purpose:**
- The five FR-837 calls (`:2201`, `:2286`, `:2456`, `:2554`, `:2662`): they run earlier (before OCR is queued and viewing copies start). (b) and (c) then find nothing (`realpath` fails, skipped).
- `stored-copies.ts`, `destroy-jobs.ts`, `fs/shred.ts`, `scan.ts`, `zotero-web.ts`, `cleanup()`, `cleanupAtLock`, the dry run (`:3235`).
- What still goes plainly at the archive's end or the batch's end: items never reached (a cancel, a pause, a stop), the item yielded when a cancel breaks the loop, a lost group's items, sidecars, unsupported entries skipped by `sniff` before they are items, a compressed download's other unpacked entries, the database copies.

## D. WHAT EACH BAD MOMENT DOES

- **Crash** between the decision and the drop, during an overwrite, or after the drop before the line is written: the copy (or a part-zeroed copy) is removed plainly at the next start (`removeStaleEntry`); the line was only pending, so a resume decides again from a fresh copy. No library change was made; R26 holds as today.
- **Lock** before the decision: `item()` throws `ProjectLockedError` (rethrown, `:1501`); no drop. Between the decision and the drop: `cutAtLock` is set, the drop returns. During the drop: the helper's calls on the held place fail and are swallowed; a shred in flight ends on an unlinked file; the held empty file is never touched (it is `work` itself, never a path inside it).
- **Destruction**: in progress at the drop, overwritten; arriving inside the helper between its check and its `rm`, unlinked (Ruling A); returned before the item's turn, readable until the item's turn then unlinked (the residual of question 4, known and bounded by the scan); after the drop, nothing left. A destruction that then fails: the copy was needed by nobody.
- **Two at once**: two batches, a batch and a capture, a batch and an OCR or a transcript edit: separate folders; the helper checks the real path against the run's own folder. Two items naming one work file (unreachable): the owner guard keeps the other item's file.
- **A failure to overwrite**: the helper removes plainly (FB1). **A failure to remove**: swallowed; the file waits for the archive's end or `cleanup`; counts unchanged.
- **A link where a file was**: skipped by the real-path check; FR-851's window is listed.
- **A file of the person's own**: its path does not lie in the work folder by spelling (step 2, no system call), and the helper's real-path check would refuse it again.
- **A cancel**: the item in hand ends with a throw if a read was given up (no drop), or returns an entry (its reads ended; drop). The group stored after a cancel (`:1334`): drops on its normal return.
- **A read still outstanding** in the file's folder: the file is skipped and goes at `cleanup`.

## E. TESTS FIRST

New `describe` blocks in `import/bulk/fr837-bulk-copies.test.ts` (question 7), using its harness: `archiveOf` with `written`/`before` hooks and `seen.afterEach` (`:554-586`), `FakeZotero`, `holdDestruction`/`retentionSeams.betweenPlanAndChange`, `shredSeams.failFor`, `destroyRaw`, `inTmp`, hard links. Each is seen failing first on 908fe52 by an assertion, not a time-out (T9, T12, T15 and T16 are pins that pass on 908fe52 and must keep passing).

| test | asserts exactly | catches |
|---|---|---|
| **T1** archive [a.pdf, b.pdf (a's bytes), c.pdf] | `counts.duplicates === 1`; `seen.afterEach[1].exists` is `{a.pdf: false, b.pdf: false, c.pdf: true}`; the project holds one source with a's bytes | (b) removed |
| **T2** as T1, a hard link to b's unpacked file taken in `written`, no destruction | after the run the link still reads b's bytes | (a) or the helper made to overwrite always |
| **T3** as T1, a destruction of another source planned and held before its change when b is decided (in b's `before` hook); hard link to b | the link reads zeros over its full length; after release and return, `inTmp(markOf a)` is `[]` | the helper replaced by a plain `rm` |
| **T4** an existing source with a DOI; archive [x.pdf (that DOI), next.pdf], `duplicates: "skip"` | `counts.duplicates === 1`; its line's reason is "A source with the same DOI or ISBN is already in the project."; `afterEach[0].exists` `{x.pdf: false, next.pdf: true}`; the existing source has no new asset | (b) for the DOI outcome |
| **T5** (M2 changed) a merge whose change is refused | `counts` `{merged: 0, failed: 1}`; `afterEach` `[{name: "merged.pdf", exists: {"merged.pdf": false}}]` | (b) through `itemError` |
| **T6** archive [odd.bin (random bytes of no known type, so `fileTypeFromFile` finds none), next.pdf]; `archiveOf` gives it reference metadata, so it is created without a file | the item's line carries the note "attached file type not supported" and no asset; `afterEach[0].exists` `{odd.bin: false, next.pdf: true}` (today `true`: the file was never claimed and never an input) | (b) for a file the item never claimed (worst's W1) |
| **T7** synthetic adapter, keys without `!/`, files under `<workDir>/zotero-web/<k>/`: items 1 and 2 queued; in item 3's `before` hook another writer stores a source holding item 1's bytes; item 3 is an archive-style key (forcing the flush, `:2069`) | item 1 reads "duplicate"; `afterEach[2]` shows item 1's and item 2's files gone; item 2 is `created` and its asset is byte-identical to its file | (c) removed; (c) moved before the store |
| **T8** (worst V1) as T7 without the other writer, item 1's file replaced by a symbolic link to a person's file before the flush; run plainly and with a destruction held | item 1 reads `failed` "The file changed during the import, so it was not imported."; the person's file is byte-identical, same inode and mtime | a drop that shreds the resolved path without `within` |
| **T9** guard: synthetic adapter, item 1 queued owning `w/one.pdf`, item 2 naming the same file, no reference metadata | item 2 `failed`, its note "same file as another item in this batch"; item 1 `created`, asset byte-identical to one.pdf | the owner check in (a) |
| **T10** Zotero Web run 1 with an attachment of an unsupported type; run 2 (nothing changed) with a later located photo holding the run at its store | run 2 made one download request; at the hold `zotero-web/<att>/` holds no file; `counts.unchanged === 1` | (b) on the early path `:1386` |
| **T11** archive [a, b, c]; paused in a's `afterEach`, then resumed with the same adapter | in the resumed run, at b's `before` hook, a's re-unpacked file does not exist; counts as before the mend | (d) removed |
| **T12** (worst P1) a folder batch with an archive in it, its folder file a duplicate of a stored source and another folder file unsupported; plainly and with a destruction held; and the Zotero Local twin (a storage file whose item is a duplicate) | the person's files are byte-identical with the same inode, size and mtime; `counts.duplicates >= 1` | (a) written with a plain `rm`, or both checks removed |
| **T13** as T1 plus T6's entry, `fsHooks` making `rm` fail with EACCES for `zip-*/*` | the same counts and stored files as without the hook; `listenUnhandled` reports nothing | a drop that lets an error out |
| **T14** (worst X1) as T3 with `shredSeams.failFor` matching b | b's file is gone when the scan moves on; counts as without the failure | the drop bypassing the helper's fallback |
| **T15** (worst L1) encrypted project, locked in c's `before` hook after b was decided a duplicate | the batch ends with "The project was locked during the import; unlock it and resume the batch."; nothing unhandled; no file under `.tmp` holds b's mark once the place is released | a drop that throws on the held place |
| **T16** Zotero Web as T10, an abandoned read registered in `zotero-web/<att>/` (`noteAbandonedRead(path, never)`) before the item is yielded, settled after the hold | at the hold the download still exists | the outstanding-read guard in (a) |

No behaviour test for: the `cutAtLock` early return and the lexical filter (the helper's own checks give the same outcome; they spare system calls and a hang). The report says so rather than inventing a test.

## F. MUTATIONS a reviewer should try (each alone)
1. Remove (b): T1, T4, T5, T6, T10 fail.
2. Remove (c)'s loop: T7 fails. Move it before `serialStore`: T7 fails (item 2 "changed").
3. Remove (d): T11 fails.
4. Remove the owner check: T9 fails (item 1 "changed").
5. Remove the outstanding-read check: T16 fails.
6. Replace the helper call with `fsp.rm` of each path: T3 fails. Replace with `shredPath` always: T2 fails.
7. Replace the helper call with `shredPath(realpath)` without the helper: T8 and T12 fail with a destruction held.
8. Let the drop's error out (remove the `catch` in (a) step 4, with a failing `realpath`): T13 fails.
9. Drop also on the throw path (a `finally` in the loop): T15 should still pass only because of the guards; run it to see whether the lock leaves a thrown error.
10. Remove `cutAtLock` and the lexical filter: expected to survive (cost lines; say so).

## G. WHAT DOES NOT CHANGE, and the tests that pin it
- Every sentence a person reads (the duplicate reasons, every `failed` reason, every file note, the lock note) and every count and outcome: `bulk.test.ts`, `refman.test.ts:1152` ("two references linking the same file"), T1-T16's count assertions.
- FR-837's stored-copy removal and its order before OCR and viewing copies: A1, A2, E1-E3, D1, Z1, M1, M3, U1, F1, UN1, UN2, FB1, OWN1, OWN2, MO1 (`fr837-bulk-copies.test.ts`); U1, H1-H3, S1-S5, N1 (`fr837-working-copies.test.ts`); C1-C3 (`fr837-capture-copies.test.ts`; `link-capture.ts` untouched).
- The registry and the sweeps: `fr834-destroy-ends-jobs`, `fr834-review-fix`, `repo/txn-temp-sweep.test.ts`.
- The lock's removal and held place: `fr825-bulk-lock.test.ts`. Abandoned reads: `bulk-abandon.test.ts`. Full disk: `disk-full.test.ts`. Cancel and resume: `cancel-saved.test.ts`. Zotero Web: `zotero-web.test.ts`, `zotero-gone.test.ts`, `zotero-conflict.test.ts`.
- The folder removed at the end: `bulk.test.ts`' checks that no `batch-` folder is left.
- **One existing test changes:** M2 (`fr837-bulk-copies.test.ts:607-620`) becomes T5 (question 1).

## H. SIZE
Small: about 25 product lines in one file (`run.ts`: (a) about 16, (b) 1, (c) 3, (d) 1, (e) 1). No sentence a person sees is added or changed. FULL process (FR-849's entry).

## I. QUESTIONS FOR THE COORDINATOR

1. **M2 pins the gap.** (a) Invert it as T5 ("a refused merge's unpacked file is gone when the scan moves on"). (b) Keep it and leave failed items out of the mend. **Recommend (a):** R911 4 widened FR-849 to exactly this case.
2. **FR-850.** (a) Stays listed; widen its entry: since FR-849, a later item naming a work file of an item that was a duplicate or failed also reads "attached file no longer present". (b) Build it now with a map of removed paths checked before the `stat`, recorded only for files actually removed (not worst's version, which changes a reachable reading, W4). **Recommend (a):** R909 3 and the entry say "when an adapter can"; none can.
3. **A destroyed file in the batch's own duplicate map** (Q2). (a) List it as a new entry for a ruling. (b) Make the map follow the index now (the batch would then import again the bytes just destroyed). (c) Ask the owner. **Recommend (a):** a change of outcome, not of copies; the copy goes at the decision either way.
4. **The residuals left plain:** an unpacked entry waiting for its turn while a destruction of its stored twin returns (readable until its turn); the item in hand at a cancel's `break`; a stop's or a lost group's files. (a) List them as one new entry, bounded by the archive's or the batch's end. (b) Build a count of destructions begun per project (`destroy-jobs.ts`) so the drop overwrites when one began since the work folder was made (shrinks nothing of the window, only the plain unlink at its end). (c) Worst's step F: `cleanup` overwrites the folder while a destruction is in progress. **Recommend (a):** the window is FR-837's own (every unreached entry has it, stored ones included), and closing it needs the destruction to reach batch folders, which R896 3 chose not to do.
5. **The lexical filter also in FR-837's `dropStored`** (C(e)). (a) Yes: one line, so that no removal call site makes a system call on a person's file (a dead network share could otherwise hold the batch beyond a cancel). (b) Only at the new sites. **Recommend (a).** OWN1, OWN2 and D1 pin that the stored path is unchanged.
6. **The lost group** (a refused merge at the recheck ends `flushInner`; the rest of the group gets no line). (a) List it as a new entry. (b) Build here (catch per item in the recheck loop as the fallback loop does). **Recommend (a):** a fault of outcomes, not of copies; its files go at `cleanup`.
7. **Where the tests go.** (a) New `describe` blocks in `fr837-bulk-copies.test.ts` (its harness; M2 lives there). (b) A new file with a copied harness. **Recommend (a).**
8. **Process.** FR-849 FULL (an adversarial review with the mutations of section F, then a second look); FR-850 stays on the list. No sentence needs the owner's approval under any recommended option.
