# Report — R19 T3 (wave 2): Bulk Import lets go of a file that stops answering (FR-780)

Worktree `.claude/worktrees/kg-3b`, branch `r19-t3-bulk`, base 7725cf0 (build 18 + T1 reviewed + F + H). Head **4a359d8** `fix(library): Bulk Import lets go of a file that stops answering (FR-780)`. Not pushed. `git status --short` is empty.

Files: `packages/library/src/import/bulk/run.ts` (modified), `packages/library/src/import/bulk/bulk-abandon.test.ts` (new). Nothing else touched.

## What was built (run.ts, lines at 4a359d8)

**The stops**
- `BatchSuspendedError` (:718): internal, name "BatchSuspendedError". `isClosingCut` (:711) also accepts it.
- `Run.suspendStop` (:778): `suspend()` aborts it with `new BatchSuspendedError()` (:904).
- `atOnce` = the existing `scanStop` = `AbortSignal.any([this.abort.signal, lockStop])` (:987). `lockStop` is kept beside it.
- The scan loop and the final flush run inside `withSourceStop(AbortSignal.any([abort, suspendStop]), …)` (:1050–1108). Every flush and checkpoint made from the loop is inside that scope.

**Before the change: let go at once** (`this.read(step, path, op)`, :1243 = `abandonable(readStop(), …)`, whose error is mapped by `stopCondition`). Each `op` catches its own failures inside, so the abandonment is never swallowed.
- In `prepareFiles`:
  - the stat (:1559);
  - `outside.check` or the realpath, as "realpath" (:1566);
  - the sniff (:1583);
  - the hash: `sha256File(real, { stop })` (:1594).
- In `importItem`, `findSidecars` and `resolveItem` are one "metadata" await (:1684). An item with no file reads no file and is not wrapped; its lookups still end at the lock, as before.
- In `revalidate` (:1852), the realpath, the lstat, the in-library check and `outside.check` are one "realpath" await, in the store turn.

**Inside the change**
- `addFiles` (the merge and the update) hashes with `sha256File(f.path, { stop: ops.tx.sourceStop(), rule: "when-stalled" })` (:2492).

**No new read on a folder known to be stuck**
- `Run.notAnswering(path)` (:1258) throws `SourceFolderNotAnsweringError` when `sourceFolderOutstanding` holds.
- It is checked before the first read of each file (:1558), again on the real path when that differs, and before each revalidate (:1851).

**Errors**
- `stopCondition` (:1232) maps a `SourceAbandonedError`:
  - a reason of `ProjectLockedError` for ANOTHER project becomes `SourceFolderNotAnsweringError`;
  - any other reason becomes `abandonReason(err)`.
- The mapping is applied in four places: `itemError` (:1264, used by `item()`'s catch and by the item-by-item fallback), `flushInner`'s catch (:1979), the `read` helper, and the head of `run()`'s catch (:1111, a safety net).
- `SourceFolderNotAnsweringError` is rethrown as the batch's condition. This is done in `itemError` (:1266) and in `flushInner`'s rethrow list (:1988). It is never retried item by item.
- New `CAUSE_TEXTS.SourceFolderNotAnsweringError` (:311), word for word as ruling 5.

**Beyond the plan's list (reads before the change the plan did not name; please look)**
- The in-library check `inLibrary(f, real)` stats the real path's ancestor folders (`onFolderPath`). It is wrapped as "realpath" (:1570).
- `planProxies` reads the location of photos and videos through `extractMetadata`, which uses exiftool, before the change. It runs in importItem, mergeInner and updateInner. I gave it a `Run.planProxies` wrapper (:1632), "metadata", and only when the item has media.
- `linkedAsset`'s `fsp.stat` of a linked file inside the merge change now goes through `stallable(stop, "stat", …)` (:2614).

## Tests (`bulk-abandon.test.ts`, 7; the plan's six by name plus one for R717)
Each test was run before the change. Results:

1. "cancel while an item's hash is held …". **Failed first**: the hold was never reached, because without a stop there is no seam, as in T1. It passes now: cancelled before release; no line; after release the resume imports each item once.
2. "a lock while a group's copy is held …". Encrypted project.
   - **Failed first**: the debug log showed "group store failed, storing item by item".
   - Now: one stall timer, the key wiped before release, the state "failed" with no failed item, and one copy of the held file.
   - There is no retry item by item: the debug log shows only "bulk import stopped: kind=ProjectLockedError".
   - No marker. After the unlock there is no source, the report shows "interrupted", and the resume finishes.
3. "suspend while a copy is held …". **Failed first**: no timer was armed. Now: paused, no line, no marker, and the resume finishes.
4. "a resume while an earlier read of its folder is outstanding …". **Failed first**: the hold was never reached. Now:
   - the seam saw no step under the folder;
   - the state is "failed" and the report holds the exact sentence;
   - after release the resume finishes, and the sentence is gone (STOPPED_NOTE).
5. "reads held, then released with no stop …". **Failed first**: no seam. Now the counts and titles equal the unheld run, and no timer was armed. Each of the steps stat, realpath, sniff, hash, metadata and copy was seen for the held file.
6. "a 200-item run leaves no abort listener behind on the project's lock stop". It **passed before** the change. It is a guard. Under the mutation "a per-read listener on the lock stop, never removed" it fails: `expected 1200 to be +0`.
7. "a lock asked of a project that is not encrypted lets go of nothing … (R717)". **Failed first**: no seam. Now no timer is armed, and the batch finishes once the held read is released.

**Mutations run (each restored):**
- Remove the mapping in `flushInner`'s catch: tests 2 and 3 fail.
- Disable the outstanding-folder check: test 4 fails.
- Add a leaking listener on the lock stop: test 6 fails.

## Researcher-visible sentences
New: "The import stopped because a folder it imports from did not answer; wait until that folder can be reached, then resume the batch to continue." For one item, it is "The item could not be imported: a folder of the item did not answer. Import it again when that folder can be reached." That item form is never produced today, because the condition always stops the batch; it is in the table as ruling 5 fixes it. Nothing else changed.

## Existing tests changed
None.

## NEEDS A RULING
1. **A cancel and the items already in hand.**
   - **What the plan says:** `revalidate`'s reads go through `abandonable(atOnce, …)`, with `atOnce` = cancel + lock.
   - **What I found:** a cancel takes effect between items, but the run still stores the group it has already prepared. The final flush at `run()` (:1104) does this, and its `revalidate` reads start AFTER the cancel. `abandonable` with a stop that is already aborted refuses without reading. So, built as written, the cancel dropped the group.
   - **The evidence:** four existing tests failed, all of them in `bulk.test.ts`:
     - "cancel after 7 items, resumeBatch …" (`expected 3 to be 7`);
     - the three Zotero Web resume tests ("R433 (1)…", "…LOWEST version…", "a download that failed before the resume…"), which rest on a cancelled batch having journaled what it had in hand.
   - **What I built:** the safe form. `readStop()` (:1253) is `cancelled ? lockStop : atOnce`. A cancel lets go of a read that is under way when it comes. A read begun after the cancel (only that final store) is let go only by the lock.
   - **The cost:** a revalidate stuck in that final store after a cancel waits until the drive answers or a lock comes. A second cancel, or the service close's cancel after `SUSPEND_TIMEOUT_MS`, does not release it.
   - **The options:**
     - (a) accept;
     - (b) let the cancel drop the group in hand: the items get no line, and a resume imports them. This changes the four tests above and the "cancel after 7 items" contract;
     - (c) give the final store after a cancel its own stop, which the service close's cancel aborts.
   - **Recommendation: (a).** The window is one revalidate of already-checked files after a person's cancel. The service's forced exit still bounds it.
2. **(Minor, for awareness) `suspendStop` is readonly and one per run, as the plan says.** A suspend withdrawn by `resume()` before it took effect leaves the stall rule armed for the rest of that run. It still cuts only a copy that gives nothing for 30 s after a stop that WAS asked. This matches the plan's wording; I recommend accepting it.

## Found in the code that the plan did not expect
- The seam `sourceTest.before("copy", …)` also sees the library's own record writes (`batch.json`, `report.*` go through `copyFileAtomic`). The tests filter the seen steps to the source folder.
- **The lock note cannot be checked as text.** "The project was locked during the import; unlock it and resume the batch." is written to the run's in-memory record only. The record's save is refused while the project is locked, and the sentence does not match `STOPPED_NOTE`, so `unsavedStops` does not keep it either. After the unlock the batch is shown "interrupted" with no note (R706/R708, pre-existing).
- Test 2 therefore pins the lock path by two things:
  - the run's own log line, "bulk import stopped: kind=ProjectLockedError". An unmapped error would log `kind=SourceAbandonedError`, and its note would be kept in `unsavedStops`;
  - the absence of any "The import stopped …" note.
- Line numbers: the plan's run.ts lines (at 605215c) are about 30 lines off after H. Each place was found by reading. The stat and hash are at :1477/:1510 before the change, not :1510/:1543.

## Runs (last summary line of each; single files, `nice -n 10`)
- `@ao/library`:
  - bulk-abandon.test.ts: 7 passed (7)
  - bulk.test.ts: 103 passed (103)
  - bulk-closing.test.ts: 2 passed (2)
  - disk-full.test.ts: 14 passed (14)
  - space.test.ts: 18 passed (18)
  - cancel-saved.test.ts: 4 passed (4)
  - failure-cause.test.ts: 5 passed (5)
  - bulk-asked-to-wait.test.ts: 1 passed (1)
  - zotero-gone.test.ts: 26 passed (26)
  - import/zotero-local.test.ts: 85 passed (85)
- `@ao/library-service`:
  - lock-clears-import-memory.test.ts: 15 passed (15)
  - lock-during-zotero.test.ts: 15 passed (15)
  - lock-during-lookups.test.ts: 8 passed (8)
- `pnpm --filter @ao/library typecheck`: clean.

minor (deferred): no test drives the merge hash (`addFiles`, :2492) or `linkedAsset`'s stat under a held read. Both are the T1 primitives with the change's own stop, as the plan places them.

## Fix round (Ruling R721) — head ca356b2

One commit on `r19-t3-bulk`: `fix(library): a read after a cancel runs under the stall rule (FR-780, R721)`.

**What changed (run.ts, lines at ca356b2)**

`Run.read` (:1248) replaces `readStop`.
- **A read begun before a cancel:** `abandonable(atOnce)` as before. A cancel or the lock lets it go at once.
- **A read begun after a cancel:** `stallable(this.abort.signal, …)`, raced against the project's lock stop.
  - The read is started.
  - If it answers, the group is stored as before.
  - If it gives no answer for `SOURCE_STALL_MS` (on the injected clock), it is given up. The error maps to an AbortError, so the batch ends `cancelled`, resumable, and the item has no line.
  - The lock still lets it go at once. The read is then registered as outstanding.
- **The store after a cancel:** the run's end path `await this.flush().catch(() => {})` (:1164) now runs inside `withSourceStop(this.ownStop, …)` (:787). Before, that flush, which stores the group in hand when a cancel came during an item, was outside the scope, so its copies did not get the cancel's stall rule.

**The reads that start after a cancel, and now get the stall rule:**
- The store of the group in hand, in `revalidate` (one "realpath" await: realpath, lstat, the in-library check and `outside.check`).
- The item in hand, when the cancel comes between two of its reads:
  - the stat;
  - the realpath or `outside.check`;
  - the in-library check;
  - the sniff;
  - the hash: `this.read("hash", real, () => sha256File(real))` (:1624). The stream is not destroyed on give-up; it reads on and closes when the drive answers. Before a cancel, the hash keeps the at-once form, which destroys its stream;
  - the metadata (sidecars and `resolveItem`);
  - `planProxies`' location read;
  - in a merge or update in hand, the same reads in `prepareFiles` and `revalidate`.

**What I wrapped beyond the plan's list (kept):**
| Read | Before or inside a change | Rule |
|---|---|---|
| The in-library check (`inLibrary`: stats the real path's ancestor folders) | before | `Run.read`: at once; after a cancel, the stall rule; the lock at once |
| `planProxies`' location read (exiftool) | before | `Run.read`, the same |
| `linkedAsset`'s stat | inside the merge or update change | `stallable(tx.sourceStop())`: T1's rule |

**Tests** (`bulk-abandon.test.ts`, a new describe "a cancel and the group in hand (R721)"). In both tests, alpha and beta are queued, and gamma, in a sub-folder, has its stat held when the cancel comes.
- "cancel, then the group in hand's revalidate read is held: after the clock fires the batch ends cancelled; no source, no journal line for the item; a resume after release imports it once".
  - **Failed first:** `expected +0 to be 1`, no limit armed.
  - Now: the read is not let go at once, and one limit is armed. After `fire()` the batch ends `cancelled`, with no source, no line and no marker. After release, the resume imports each item once.
- "cancel, then revalidate answers: the group in hand is stored as before". This is the existing `bulk.test.ts` test "cancel after 7 items, resumeBatch …" (passes unchanged). It is not duplicated.
- "a lock while a revalidate read started after a cancel is held: let go at once". Encrypted project.
  - It **passed before** this fix, because my first build already gave the lock at once. It is a guard.
  - Under the mutation "after a cancel, the stall rule only, no lock race" it fails: the batch never stops.
  - Now: the key is wiped and the batch ends with no clock fired. The state is `cancelled`, because the cancel came first and the end path's store is the one the lock let go. There is no marker, and no source or line after the unlock.

**Found while writing them:** gamma's abandoned read puts its folder "outstanding". When gamma sat in the same folder, the store of the group in hand was refused by `notAnswering`, which swallows the refusal at the end path, so nothing was read. That is right: the folder is known stuck. So the tests put gamma in a sub-folder.

**NEEDS A RULING:** none. Point 1 above is settled by R721.

**Runs:**
- bulk-abandon.test.ts: 9 passed (9)
- bulk.test.ts: 103 passed (103)
- bulk-closing.test.ts: 2 passed (2)
- service lock-clears-import-memory.test.ts: 15 passed (15)
- `@ao/library` typecheck: clean

## Second fix round (Ruling R724, then R727) — head ce00278

Fresh implementer. Four commits on `r19-t3-bulk` over ca356b2: 67fb9c8 (I1), b28be21 (I2), efa43b9 (I3), b19c2d5 (Minors). Not pushed. `git status --short` empty. No researcher-visible sentence new or changed. Files touched: `import/bulk/{run,scan,scan-read (new),bulk-abandon.test}.ts`, `import/{refman,calibre,zotero-local,zotero-rdf}.ts`, `fs/source-stop.ts`. Not touched: attach.ts, consent-docs.ts, watch.ts, apps/library-service.

### I1 — the adapters' scans (67fb9c8)
- New `import/bulk/scan-read.ts`: `scanRead(signal, step, path, op, hooks)` = `abandonable` whose `SourceAbandonedError` becomes `abandonReason(err)` — the stop's own reason, exactly what `signal.throwIfAborted()` throws between entries (the cancel's AbortError → `cancelled`; the lock's ProjectLockedError → the lock path). Other rejections pass unchanged. `folderListing(dir)` = `join(dir, "*")`: the key under which a folder's `readdir` is seen at the seam and registered, so the folder itself counts as outstanding (a key equal to the folder would register its PARENT).
- Every read now wrapped, with the scan's own `signal` (see the table).
- Behaviour change beyond the plan, for the lock only: Calibre's copy-catch (`calibre.ts:219`) now rethrows `signal.reason` when the signal aborted, so a lock during the copy of metadata.db takes the lock's path instead of "unreadable"; the RIS/BibTeX/CSL/RDF export catch (`refman.ts` exportAdapter) likewise never turns the stop into an "unreadable" item.
- Threading: `checkFiles(links, signal?)` (refman.ts:347), `recordItem` `extra.signal`, `exportAdapter`'s `toItem(record, keys, baseDir, signal)`; the four export adapters (BibTeX, RIS, CSL-JSON, Zotero RDF at zotero-rdf.ts:410) forward it. Zotero Web's `checkFiles` call passes none (its files are the library's own work folder; unchanged).

**Table of every scan read and its rule** (all "at once" with the scan's signal = cancel + lock):
| Read | file:line | step / seam path |
|---|---|---|
| folder walk: listing (`readDirSorted`) | scan.ts:262 | stat, `folderListing(dir)` |
| folder walk: lstat / stat (a link) of each entry | scan.ts:254 | stat, the file |
| folder walk: type sniff of each file | scan.ts:256 | sniff, the file |
| folder count: listing, a link's stat, a ZIP's entry count | scan.ts:370, :379, :378 | stat / stat / open |
| ZIP entries unpacked into the work folder: lstat + sniff | scan.ts `zipItems` → `sniff` | stat, sniff (library's own disk; harmless) |
| exports (RIS, BibTeX, CSL-JSON, Zotero RDF): the export file (stat + readFile) | refman.ts:453 | open, the export |
| exports, Zotero desktop, Calibre: each linked file's stat (every candidate path) | refman.ts:361 | stat |
| … its type sniff | refman.ts:385 | sniff |
| Calibre: the library folder's realpath | calibre.ts:208 | realpath, `folderListing(root)` |
| Calibre: copy of metadata.db (+ -wal/-shm, journal) | calibre.ts:210 | open, `metadata.db`; a late copy is removed (`onLate`) |
| Calibre: realpath of each book file (`locate`) | calibre.ts:185 | realpath |
| Zotero desktop: copy of zotero.sqlite (+ better-bibtex.sqlite) | zotero-local.ts:430 | open, `zotero.sqlite`; a late copy is removed |

**Not mended (with reason):**
- `extractArchive` of a ZIP (scan.ts:277): yauzl opens the archive itself and writes the entries into the work folder; giving it up would leave a late writer in the work folder. It keeps its own signal check between entries.
- `zipAdapter.count` (scan.ts:402) and `zipItems` of a single-ZIP batch: same library; the ZIP adapter was not in the ruling.
- After a copy is made, Calibre and Zotero open their LOCAL copies with better-sqlite3 (calibre.ts:100, zotero-local.ts:457/461), synchronously: nothing of the source drive.
- The device import adapter (`device.ts:184` readdir, `:200` stat, `:215-241` exiftool metadata and duplicate hashing, `:277` sniff) reads every file the same unwrapped way. Not named in R724; see NEEDS A RULING.

**Tests (`bulk-abandon.test.ts:557`, describe "…(R724 I1)")** — `it.each` over 11 holds: the walk's listing (2nd listing: the count's is 1st), lstat, sniff; RIS export file, a linked file's stat, sniff; Calibre's metadata.db copy, a book file's realpath; Zotero's zotero.sqlite copy, an attachment's stat, sniff. Each: held → `runOn(h)` is undefined (the run's last progress names no item, so the held read is the SCAN's, not the run's later read of the same path) → cancel → `cancelled` before release, no limit armed, no source, no line, no marker → release → resume finishes, each key once, sources = created + needs-review (3 / 3 / 5 where known). Plus "the project's lock while the folder walk's lstat is held" (encrypted): key wiped, batch stops with `bulk import stopped: kind=ProjectLockedError` before release, nothing stored, resume after unlock imports 3.
- **Failed first:** a first draft passed before the mend (the held "stat #1" was then the run's own stat of the same file); the `runOn` assertion was added. Then all 12 were run with the five adapter files restored to HEAD: **12 failed** (the listing and the "open" cases: hold never reached; the others: `expected '000-alpha.pdf' / 'zotero:AAAA1111' / … to be undefined`). With the mend: 12 passed.

### I2 — a resume touches nothing of a stuck folder (b28be21)
- `sourceFolders(adapter)` (run.ts:204): the adapter's `roots` plus its own folder (a folder kind's location, Zotero's data folder without `#library=`, an export file's folder). Zotero Web: none. `sourceFoldersNotAnswering` (run.ts:217).
- `Run.run` (run.ts:1026): first thing in the `try`, before lookups, `OutsidePolicy.create` (which realpaths the roots), the count and the scan: `throw new SourceFolderNotAnsweringError()` → the existing path: `failed`, ruling 5's sentence, resumable, STOPPED_NOTE drops it on resume.
- `resumeBatch` (run.ts:2853): `refuseLibrarySource` (realpath + stat of the folder itself) is skipped when the folders are not answering — the run then stops before reading anything, so there is nothing for that check to guard. The per-file checks in `prepareFiles` and `revalidate` stay.
- **Test** (`bulk-abandon.test.ts:753`, P5): `node:fs/promises` instrumented with a pass-through `vi.mock` (records access/lstat/open/opendir/readFile/readdir/realpath/stat; file-type's own open is not seen). Cancel while alpha's hash is held, then resume: ZERO calls under or on the folder, state failed, the sentence; after release a resume imports the three once and the sentence is gone. **Failed first** (run.ts at HEAD): 7 calls — `realpath <dir>`, `stat <dir>` ×2, `realpath <dir>`, `readdir <dir>` ×2, `lstat <dir>/000-alpha.pdf`.

### I3 — a withdrawn suspend leaves nothing armed (efa43b9)
- `Run.suspendStop` is no longer readonly (run.ts:808); `resume()` replaces it when aborted (run.ts:933), with the comment that a copy in flight keeps its armed limit (cannot be un-armed).
- `ownStop` is now a function (run.ts:823) returning `AbortSignal.any([abort, current suspendStop])`, made once per controller.
- To make "every copy that STARTS after the withdrawal runs with no stop" hold INSIDE one group change (alpha and beta are copied in the same change), `withSourceStop` in `fs/source-stop.ts` now also accepts a function, which `currentSourceStop()` calls (source-stop.ts:242); `Tx.sourceStop()` is evaluated per copy and per merge-hash file. So the stop is taken per in-change read from the current controller, which is finer than "per flush". (A per-flush `withSourceStop` would NOT pass P6: both copies are in one change.) T1's signature is extended, not changed; source-stop.test.ts 11/11 unchanged.
- **Test** (`bulk-abandon.test.ts:797`, P6): alpha's copy held, `suspend()` (1 limit), `resume()`, alpha released, beta's copy held: `armed()` 0; `fire()`; still running; beta released → `finished`, 3 stored, one copy of beta. **Failed first:** `expected 1 to be +0` at the "nothing armed" line. Existing suspend tests (test 3, bulk-closing 2/2, service lock-clears-import-memory 15/15) pass unchanged.

### Minors (b19c2d5)
- **M1** (`:842`): alpha, beta queued; gamma in `zz/` held in the walk; meanwhile an abandoned read is registered in their folder (`noteAbandonedRead`); released → the group's store starts no read of alpha or beta, `failed` with the sentence, nothing stored; resume once it answers imports 3. A guard: **fails under the mutation "drop `Run.notAnswering` in revalidate"** (`expected [['realpath', …], …(5)] to deeply equal []`); restored.
- **M2** (`:890`, `it.each`): stat (2nd on the file: the walk's is 1st), realpath, the in-library check (realpath #2), sniff (2nd), metadata, `planProxies` (a camera TIFF, project with `locationMetadata: keep`). Each: held, `runOn(h)` is that item, cancel → `cancelled` before release, no limit, nothing stored; resume imports everything once. Guards: **under "unwrap the in-library check" its case fails** (a first draft did not: the hold landed on the group store's later realpath — hence the `runOn` assertion); "unwrap the sniff" → hold never reached. Restored.
- **M3**: `export const bulkRunTest: { atOnce?: AbortSignal }` (run.ts:731), set only under `NODE_ENV === "test"` (run.ts:1038). The 200-item test now also asserts 0 abort listeners on that composite after the run. **Under the mutation "one never-removed listener on atOnce per read": `expected 1000 to be +0`**; restored. (This extends the T3 test "a 200-item run leaves no abort listener behind…"; named here as the one existing test changed.)
- **M4**: `Run.read(step, at: string | string[], op)` (run.ts:1301): the first path is the seam's and `abandonable`'s; the others are registered with `noteAbandonedRead` on give-up (`onAbandon`, and in the after-cancel lock race), with a promise that settles when the op settles. `planProxies` passes every media path (run.ts:1739); the metadata read passes the real path and the path as found (run.ts:1789: its sidecars' folder). Tests (`:922`, `:941`): a linked file's metadata held → both the real folder and the found folder outstanding; two photos in A and B, planProxies held on A → B outstanding, and a later batch's item in B is refused with the sentence, reading nothing in B. **Failed first** (`expected false to be true`, both).
- **M5** (`:1014`, `:1034`, `it.each` × merge hash, linked file's stat): two batches with the same DOI, the second merged (`duplicates: "merge"`, and `fileHandling: "link"` for the stat). The in-change read held (2nd hash / 2nd stat of the file) → cancel → one limit armed, not let go at once → (a) released: merge finished, 2 originals, no limit left; (b) `fire()`: `cancelled`, 1 original, no marker, release, resume merges once. Guards: **under "addFiles hash and linkedAsset's stat without a stop" all four fail** (no stop → no seam → hold never reached). Restored.

### Must still hold — checked
`bulk.test.ts` 103/103 unchanged; batch H's `lock-clears-import-memory` 15/15, `space` 18/18, `cancel-saved` 4/4; the adapters' own files `refman.test.ts` (Calibre, RIS, BibTeX, CSL, RDF) 142/142 and `zotero-local.test.ts` 85/85 unchanged; T1's `source-stop.test.ts` 11/11, `copy-abandon.test.ts` 9/9.

### NEEDS A RULING (as first written; both settled by R727, see below)
1. **The device import adapter** (`device.ts` 184/200/215-241/277) reads every file with no stop, exactly as I1 described for the four named adapters; R724 named only those four. Recommend mending it the same way (`scanRead` with the scan's signal), or listing it as an FR.
2. **A fresh START (not a resume) on a folder with an outstanding read** still runs `refuseLibrarySource` and `preflightSpace` (realpath + stat of the folder itself) in `startBatch` before the run's I2 check stops it. Options: (a) accept; (b) skip them as the resume does (the run then stops before reading); (c) refuse the start outright with `SourceFolderNotAnsweringError` (T5 answers it with "The folder did not answer. Try again when it is reachable."). Recommend (c).

### Runs (single files, `nice -n 10`)
- bulk-abandon.test.ts: 36 passed (36)
- bulk.test.ts: 103 passed (103); bulk-closing: 2 passed (2); disk-full: 14 passed (14); space: 18 passed (18); cancel-saved: 4 passed (4)
- refman.test.ts: 142 passed (142); zotero-local.test.ts: 85 passed (85); zotero-web.test.ts: 95 passed (95); device.test.ts: 28 passed (28)
- fs/source-stop.test.ts: 11 passed (11); repo/copy-abandon.test.ts: 9 passed (9)
- service lock-clears-import-memory.test.ts: 15 passed (15)
- `@ao/library` typecheck: clean

### R727 (ce00278): the device adapter, a fresh start and a dry run
One commit, `fix(library): the device scan, a new batch and a dry run let go of or leave alone a stuck folder (FR-780, R727)`.

**1. The device adapter** (`import/device.ts`): every per-file read goes through `scanRead` with the scan's own signal, ending as the other four: the listing (:188, `folderListing(dir)`), the lstat/stat (:202), the duplicate hash (:244), the exiftool metadata (:220), the type sniff (:279; `scanFile`/`toItem` now take the signal). Tests: five new cases in the I1 `it.each` (`bulk-abandon.test.ts`, "the device adapter's …": listing, lstat, hash, metadata, sniff; three PNGs of one size, project with `device_import` and `locationMetadata: keep` added to the I1 governance). **Failed first:** the listing case: hold never reached; the four others: `expected 'IMG_0001.png' to be undefined` (the held read was the run's). Now they pass.

**Also found while drawing up the list below, and mended in the same commit:** the run's `OutsidePolicy.create` realpaths the batch's roots and the approved folders at the start of `run()`, before the scan, with no stop. It is now one `Run.read("realpath", …)` (run.ts:1045ff), registered under each of those folders. Test: an I1 case "the run's realpath of the batch's roots". **Failed first** (hold never reached).

**2. A fresh start and a dry run.** The dry run has the same shape (`refuseLibrarySource`'s realpath + stat of the folder, then the scan): both are now refused. `startBatch` (run.ts:2783) and `dryRun` (run.ts:3095, after the project's lock check) throw `SourceFolderNotAnsweringError` when `sourceFoldersNotAnswering(adapter)` (its roots and its own folder), before anything is read. No batch is made, no record and no journal written. The service's answer for that error is T5's (not in this worktree). Test: `it.each` "a new batch" / "a dry run" in describe "…(R727)": with `node:fs/promises` instrumented, zero calls on or under the folder, the thrown error, `listBatches` empty, no source; after the read settles the same call reads the folder (calls seen) and imports 3 / previews 3. **Failed first:** `expected undefined to be an instance of SourceFolderNotAnsweringError` (both).
- One test of this round changed: the M4 planProxies test's later batch now names another folder as its own location ("Other"). Its own folder is otherwise refused at the start by R727, and the test still shows the per-file refusal in B.

**Not mended, before any batch exists (no stop exists yet; each is refused first by the R727 check when a read is outstanding):** `preflightSpace`'s size of the Zotero data folder's databases (`zoteroCopyBytes`, run.ts:682) and the dry run's (run.ts:3072); `refuseLibrarySource`'s realpath and stat (run.ts:191ff).

### The closed list: every adapter and every other caller that feeds Bulk Import a file to read
| # | Who | file:line | Its own reads of the researcher's files |
|---|---|---|---|
| 1 | folder walk and count | bulk/scan.ts:254, :256, :262, :370, :378, :379 | wrapped |
| 2 | ZIP inside a folder / single ZIP batch (`zipItems`, `zipAdapter`) | bulk/scan.ts:277 (`extractArchive`), :402 (`zipEntryCount`) | NOT wrapped: yauzl opens the archive itself and writes the entries into the work folder (listed under "not mended"); the unpacked entries' lstat and sniff (library's own disk) are wrapped |
| 3 | BibTeX | refman.ts:927 → exportAdapter :453 and checkFiles :361/:385 | wrapped |
| 4 | RIS | refman.ts:1041 → same | wrapped |
| 5 | CSL-JSON | refman.ts:1156 → same | wrapped |
| 6 | Zotero RDF | zotero-rdf.ts:408 → same | wrapped |
| 7 | Calibre | calibre.ts:185, :208, :210 (+ checkFiles) | wrapped; the copy of metadata.db is then read with better-sqlite3 on the library's disk |
| 8 | Zotero desktop | zotero-local.ts:430 (+ checkFiles :558ff) | wrapped; the copy is then read with better-sqlite3 on the library's disk |
| 9 | Zotero Web (and the Zotero sync, zotero-sync.ts:458/:514; zotero-web.ts:1457/:1473) | zotero-web.ts:1156-1157, :1210 | reads nothing of the researcher's: only files it downloaded into the batch's work folder (out of scope, plan §2 A) |
| 10 | Device import | device.ts:188, :202, :220, :244, :279; `importDeviceFolder` device.ts:363 | wrapped (R727) |
| 11 | The run itself before the change (stat, realpath, in-library check, sniff, hash, metadata, planProxies, revalidate, the roots' realpath) | bulk/run.ts `Run.read`, `prepareFiles`, `revalidate`, :1045 | wrapped (cancel/lock at once; after a cancel the stall rule, R721) |
| 12 | The run inside the change (copies, merge hash, linked stat) | Tx.copyFile; run.ts `addFiles`, `linkedAsset` | stall rule (T1) |
| 13 | Before any batch exists: `refuseLibrarySource`, `preflightSpace`'s Zotero database size, the dry run's | run.ts:191ff, :682, :3072 | NOT wrapped (no stop exists yet); refused before them when a read is outstanding (R727) |
| 14 | Library service routes (`routes/import.ts:97/:99/:121/:184`), its close (`state.ts:1483`) | apps/library-service | reads nothing itself: hands an adapter or a batch id to the library |
| 15 | Command line (`apps/cli/src/commands/import.ts:40`, `:44`) | apps/cli | NOT wrapped: it stats the path given to choose the adapter (its own process; no stop to give; outside this task's files) |

Fifteen entries: eleven wrapped or under the stall rule (1, 3–8, 10–12); one reads only the library's own files (9); one reads nothing itself (14); three are not wrapped, each with its reason (2, 13, 15).

### For the reviewer: the extension of T1's `withSourceStop`
- The new signature (fs/source-stop.ts): `export function withSourceStop<T>(stop: AbortSignal | (() => AbortSignal | undefined) | undefined, fn: () => Promise<T>): Promise<T>`. `currentSourceStop(): AbortSignal | undefined` is unchanged in type; when the scope holds a function it calls it (source-stop.ts:242). Callers that pass a signal behave exactly as before.
- **Why wrapping per flush could not pass P6:** a group of up to 32 items is stored in ONE governed change, and its copies run one after another inside that change. In P6, alpha and beta are both in that change. A `withSourceStop(currentStop, flush)` entered when the flush begins would hand the withdrawn suspend's ABORTED stop to every copy of that change, beta's included: beta's copy would arm the limit and a silent beta would be cut. With the function, `Tx.sourceStop()` (called per copy, mutate.ts:293, and per merge-hash file) takes the stop at the moment each copy starts.
- T1's three files pass unchanged: `fs/source-stop.test.ts` 11/11, `fs/atomic-abandon.test.ts` 10/10, `repo/copy-abandon.test.ts` 9/9. T2's (`import/attach-abandon.test.ts`, `consent-docs-abandon.test.ts`) and T4's (`import/watch-abandon.test.ts`) are NOT in this base (T1 only), so they cannot be run here. The coordinator runs them on the join.

### NEEDS A RULING (R727 round)
None.

### Runs (R727 round)
- bulk-abandon.test.ts: 44 passed (44)
- bulk.test.ts: 103 passed (103)
- device.test.ts: 28 passed (28)
- fs/source-stop.test.ts: 11 passed (11); fs/atomic-abandon.test.ts: 10 passed (10); repo/copy-abandon.test.ts: 9 passed (9)
- refman.test.ts: 142 passed (142); zotero-local.test.ts: 85 passed (85)
- `@ao/library` typecheck: clean

## Third fix round (Ruling R729) — head 45563a5

Fresh implementer. Two commits on `r19-t3-bulk` over ce00278: 996bcc8 (N1) and 45563a5 (N2 and the three Minors). Not pushed. `git status --short` is empty. No researcher-visible sentence is new or changed. Files: `import/bulk/{scan-read,scan,run,outside,bulk-abandon.test}.ts`, `import/{refman,zotero-local,calibre}.ts`, `fs/source-stop.ts` (doc only). I did not touch attach.ts, consent-docs.ts, watch.ts or apps/library-service. No existing test was changed. The new tests take `bulk-abandon.test.ts` from 44 to 50.

### N1: a linked file outside the batch's folders (996bcc8)
- `scanRead` (scan-read.ts:21) now checks the path before it issues the read. If the path's folder has an abandoned read outstanding (`sourceFolderOutstanding(path)`), it rejects with `SourceFolderNotAnsweringError` and reads nothing. A signal that has already aborted is refused first, with the stop's own reason. A listing's key `folderListing(dir)` = `dir/*` checks `dir` itself. Every wrapped scan read goes through `scanRead`: the walk, the count, the exports, `checkFiles`, Calibre, Zotero desktop, the device adapter, and (N2) the ZIP.
- Some catches would otherwise have turned the refusal into an "unreadable" or "missing or damaged" item. They now pass it on: refman.ts:464 (the export catch), zotero-local.ts:447, calibre.ts:221, and in the next commit scan.ts:321 (`zipItems`).
- The run's catch already turns that error into `failed` with ruling 5's sentence. It is resumable, and it is never retried item by item.
- **Test** (bulk-abandon.test.ts:1188, describe "…(R729 N1)"). This is P7:
  - Setup: a RIS export in `Export/` links absolute paths in `Elsewhere/`, approved with `approveOutside`. The scan's stat of `Elsewhere/000-alpha.pdf` is held (`runOn` undefined: the read is the scan's), then Cancel. The result is `cancelled`, and that folder is outstanding.
  - Resume while the read is outstanding:
    - the seam saw nothing under `Elsewhere/`;
    - the instrumented `node:fs/promises` recorded no real call under `Elsewhere/`;
    - the hold has not been released;
    - the state is `failed` with no failed item, the report holds the sentence, and nothing is stored or journaled.
  - After release and settle: the resume `finished` and imported 3 items, each key once, and the sentence is gone.
  - **Failed first:** `expected [['stat', …/Elsewhere/000-alpha.pdf], ['sniff', …]] to deeply equal []`. The resumed scan's stat and sniff reached the seam again.

### N2: unpacking a ZIP (45563a5)
- **`zipItems` (scan.ts:297):** `extractArchive` is one `scanRead(signal, "open", zipPath, …)`.
  - It is let go at once at a Cancel or the lock.
  - Given up, it starts no new entry, because its signal has aborted (`throwIfAborted` before each entry).
- **Late writes are removed, by the same means as the database copies:**
  - A late answer: `onLate` → `removeLateUnpacking(dest)` (scan.ts:277).
  - A late failure: the op's own catch does it before it rethrows, when `onAbandon` has marked the op given up. This matches `copyDatabases`, which removes its own folder on failure.
  - In both cases the abandoned read stays registered until that removal is done. So "the read settled" means "the folder is clean".
  - The late entries are dropped. Nothing of them reaches the library.
- **The catch** (scan.ts:319) now throws the stop's own reason whenever the signal has aborted. Before, a lock during the unpacking (or a lock between two entries, an old fault) turned the archive into an "unreadable" item, and the batch then *finished*. The lock test fails under that mutation: `expected 'finished' to be 'failed'`.
- **Beyond the review, same gap:** `zipAdapter.count` (scan.ts:444) also ignored the signal, so a stuck count of a single-ZIP batch hung a Cancel the same way. It is now `scanRead(signal, "open", …)`. A folder's count already wrapped its ZIPs.
- **The order of the two cleanups:**
  - `Run.cleanup` (run.ts:981) and the dry run's `finally` (run.ts:3239) now drop the work folder's name from `activeTemp` FIRST, then remove the folder.
  - `removeLateUnpacking` removes its own `zip-<n>` folder. Then it removes the batch's work folder (`rmdir`: only if empty) when its name is no longer in `activeTemp`.
  - A late writer that wrote before the run's removal is taken by that removal. One that wrote after it, recreating the folders through yauzl's recursive `mkdir`, is cleaned up by `removeLateUnpacking`, which runs only after the writer has finished.
  - With the old order (remove, then drop the name), a late cleanup that ran in between would see the name still active and leave an empty work folder.
  - A resume of the batch reuses the name `batch-<id>`, but it holds it in `activeTemp` and unpacks under a new `zip-<n>` (a module-wide counter), so a late cleanup never touches the resume's files. A resume that has not yet made its folder re-creates it (`ensureWorkDir` removes, then makes it).
  - Residual: if the late `rmdir` and a resume's `ensureWorkDir` overlap, the empty folder can be removed under the resume. Its unpacking makes it again (recursive `mkdir`). This is not pinned by a test (not deterministic).
- **Tests** (bulk-abandon.test.ts:1250, describe "…(R729 N2)"):
  1. `it.each` "three PDFs" / "an empty archive" (:1262). A ZIP batch's unpacking is held (the 2nd "open" of the archive; the 1st is the count's), then Cancel:
     - before release: `cancelled`, no limit armed, nothing stored, no line;
     - after release and settle: `<Library>/.tmp` holds nothing of `batch-<id>`;
     - a resume imports each entry once (3 / 0), and nothing is left again.
     - With the held op started after the abort, the three-PDF case exercises the late FAILURE path and the empty archive the late ANSWER (`onLate`) path.
  2. The lock, in an encrypted project (:1296):
     - before release: the key is wiped; the run's log line is `bulk import stopped: kind=ProjectLockedError …` (the lock note itself cannot be saved while locked, R706); `failed` with no failed item, nothing stored, no marker;
     - after release: nothing is left in the work folder;
     - after the unlock, a resume imports 3, each once.
  3. A new case in the I1 `it.each` (:611): "the ZIP adapter's count of its archive".
  - **Failed first:** all four, each with "… to be held did not happen within 30000 ms" (no seam: the reads were unwrapped).
- **Mutations** (each restored; I compared the file with `cmp` before the commit):
  - no cleanup at all: the 3 N2 tests fail (`expected [ Array(1) ] to deeply equal []`);
  - `onLate` only removed: the empty-archive case fails;
  - the failure-path cleanup only removed: the three-PDF case and the lock case fail;
  - the catch without the stop's reason: the lock case fails.

### The Minors (45563a5)
- **M1** (run.ts:933): the comment on a withdrawn suspend now says that if the copy already in flight is then given up, its change fails with `BatchSuspendedError` (a closing cut), so the batch ends `paused`. That is resumable and keeps nothing of the item.
- **M2** (fs/source-stop.ts:234): doc only. A function stop REPLACES any outer stop for the whole of `fn`. If it returns undefined, a read has no stop at all, and the outer one is not consulted. `ownStop`, the only caller that passes a function, always returns a signal. No code change, so T1's three files are unchanged in behaviour.
- **M3** (run.ts:1048, outside.ts:61): `OutsidePolicy.create` takes an optional `realOf`. The run passes one that makes each root's and each approved folder's realpath its OWN `Run.read("realpath", folderListing(f), …)`; the work folder, the library's own, is read plainly.
  - They still run in parallel, as before.
  - A read given up is registered only under its own folder and only until it answers. A folder whose realpath had already answered is never registered.
  - The M4 tests (`Run.read`'s list of paths for metadata and `planProxies`) are unchanged and pass.
  - **Test** (bulk-abandon.test.ts:1091, "R729 M3: …"): an approved folder is remembered, the root's realpath is held, then Cancel. The root is outstanding, and `sourceReadsOutstandingUnder(approved)` is undefined.
  - **Failed first:** `expected Promise{…} to be undefined`.

### NEEDS A RULING
None. For awareness:
1. The wrap of `zipAdapter.count` goes beyond the review's list (same gap, one line, pinned by a test).
2. The catch fix in `zipItems` also mends an older fault: a lock between two entries made the archive "unreadable".

### Runs (single files, `nice -n 10`, after the second commit)
- bulk-abandon.test.ts: 50 passed (50)
- bulk.test.ts: 103 passed (103)
- refman.test.ts: 142 passed (142)
- zotero-local.test.ts: 85 passed (85)
- zotero-web.test.ts: 95 passed (95)
- device.test.ts: 28 passed (28)
- extract/zip.test.ts: 1 passed (1)
- bulk-closing.test.ts: 2 passed (2); disk-full.test.ts: 14 passed (14); space.test.ts: 18 passed (18); cancel-saved.test.ts: 4 passed (4)
- fs/source-stop.test.ts: 11 passed (11); fs/atomic-abandon.test.ts: 10 passed (10); repo/copy-abandon.test.ts: 9 passed (9)
- service lock-clears-import-memory.test.ts: 15 passed (15)
- `@ao/library` typecheck: clean
