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
