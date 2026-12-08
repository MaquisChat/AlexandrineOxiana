# FR-849 — builder's report

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-833`, branch `fr-849-bulk-copies`, base 85f70f9.
**Head: 7d11494** (one commit: tests and mend together). Not pushed. `git status --short` is empty.
FR-850 is NOT built (Ruling R918 2). No new sentence, no migration, no new dependency, no change to the lockfile.

## What changed

All product changes are in one file, `packages/library/src/import/bulk/run.ts`.

- **New private method `dropItemCopies(item)`**, placed beside `dropStored`. It never throws. Its steps, in order:
  1. It returns at once when the run has no work folder, or when the lock has taken the folder (`cutAtLock`).
  2. For each of the item's files, it keeps the path only when all of these hold, checked in this order:
     - the path lies inside the work folder by its spelling (`within`, no system call);
     - no abandoned read is outstanding in its folder (`sourceFolderOutstanding`);
     - `realpath` succeeds, and no other item of the run owns the real path (`fileOwners`).
  3. It hands the kept paths to FR-837's helper `dropStoredCopies`. The helper is unchanged and keeps all its own checks.
  4. Everything is wrapped in a `try`/`catch` that swallows any error.
- **The run loop**: after `item()` returns an entry, `dropItemCopies(item)` runs. A null entry is a queued item, which the flush handles. A throw is a stop, so nothing is removed.
- **`flush()`** is now `async`. It notes the group, awaits `serialStore(... flushInner)`, then drops the copies of each item of that group. The drop runs outside the store's turn. On a throw nothing is removed.
- **The resume branch** (`this.passes(item.key)`): an item passed by drops its copies before `continue`.
- **`dropStored`** (FR-837's call sites) passes on only the paths that lie inside the work folder by their spelling (Ruling R918 5).

Left unchanged: `stored-copies.ts`, `destroy-jobs.ts`, `fs/shred.ts`, `scan.ts`, `zotero-web.ts`, `cleanup()`, `cleanupAtLock`, the dry run, and the five FR-837 calls.

## Tests (all in `packages/library/src/import/bulk/fr837-bulk-copies.test.ts`, new `describe` blocks; R918 7)

The harness grew four optional hooks; no existing test needed them:
- the repository mock: `afterGroup`;
- the `fs/promises` mock: `beforeRm`, `onMkdir`, and `onCall`, which is told of each realpath, lstat, stat, open and rm;
- `archiveOf` entries gained optional `key`, `dir`, `meta: false` and `same`.

| test | what it pins | at base 85f70f9 |
|---|---|---|
| T1 | archive [a, b = a's bytes, c]: one duplicate; one source holds a's bytes; when the scan asks for c, `{a: false, b: false, c: true}` | failed (b true) |
| T2 | as T1, a hard link to b with no destruction: the link still reads b's bytes (b is never overwritten without cause) | passed (a guard) |
| T3 | as T1, a destruction of another source held from b's `before` hook: b's file is gone when the scan moves on; the link reads zeros over its full length; once the destruction has returned, `inTmp(a's mark)` is empty | failed (b true) |
| T14 | as T3, b's overwrite failing (`shredSeams.failFor`): b is gone when the scan moves on; counts duplicates 1, failed 0, created or needs-review 2 | failed (b true) |
| T4 | DOI skip: one duplicate; its line reads "A source with the same DOI or ISBN is already in the project."; the existing source has no asset; `afterEach[0]` is `{x: false, next: true}` | failed (x true) |
| T5 | M2 inverted (R918 1): counts `{merged: 0, failed: 1}`; `afterEach` is `[{merged.pdf: false}]` | failed |
| T6 | odd.bin (no known type) with reference metadata: stored without an asset; its line carries the note "attached file type not supported"; `afterEach[0]` is `{odd.bin: false, next.pdf: true}` | failed (odd true) |
| T7 | one and two queued; another writer, through the project queue, stores one's bytes before three (an archive entry, which forces the flush): one reads duplicate; two is stored byte-identical; one's and two's files are gone at `afterEach[2]` | failed (one true) |
| T8 ×2 | as T7 without the other writer, one's file replaced by a symbolic link to a person's file, run plain and with a destruction held: one fails with "The file changed during the import, so it was not imported."; the person's file has the same bytes, inode, size and mtime | passed (a guard) |
| T9 | one queued owning `w/one.pdf`; two names the same file and has no metadata: two fails; one is stored byte-identical | passed (a guard) |
| T10 | Zotero Web unsupported attachment, run 2 with `full: true`: one download request; unchanged 1; at the batch's own removal of the work folder, `zotero-web/<att>/` holds no file | failed (the file was there) |
| T11 | archive [a, b, c], suspended after a's store, resumed with the same adapter: counts are created or needs-review 3, failed 0, duplicates 0; a's re-unpacked file does not exist at b's `before` hook | failed (a existed; the counts held) |
| T12 ×4 | a folder batch with an archive in it (a duplicate file and an unsupported file), and the Zotero Local twin (a storage file whose item is a duplicate), each run plain and with a destruction held: the person's files have the same bytes, inode, size and mtime; at least one duplicate | passed (a guard) |
| OWN3 | Ruling R918 5: once the group of a folder's own files is stored, no realpath, lstat, stat, open or rm is made on those files | failed (two `realpath` calls from `dropStored`) |
| T13 | as T1 plus odd.bin, every rm of a `zip-*/*` file failing: the same state, counts and stored hashes as when the removals work; nothing unhandled | passed (a guard) |
| T15 | encrypted project locked at c's `before` hook after b's duplicate: state failed, duplicates 1, failed 0; the debug line `bulk import stopped: kind=ProjectLockedError class=ProjectLockedError`; no `.tmp` file holds the mark; no batch folder; nothing unhandled | passed (a guard) |
| T16 | as T10, an abandoned read registered in `zotero-web/<att>/` when the adapter makes that folder: the download is still there at the batch's own removal | passed (a guard) |

The failing runs before the mend: `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/b27/FR849-1-red.log` (first version of the tests) and `FR849-2-red.log` in the same folder (final assertions: 10 failed, 30 passed). Every failure is an assertion; none is a time-out.

No behaviour test was written for the `cutAtLock` early return. As the design says, the helper's own checks give the same outcome; the early return only spares system calls. The lexical filter is pinned by OWN3 (R918 5).

## Test results

Every file was run alone, in the foreground, at `nice -n 10`, with the package's own time-outs. Logs are in `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/b27/`. The slowest tests:
- 5 files show none because no test passed the reporter's 300 ms threshold: failure-cause.test.ts, device.test.ts, and the T10, T11 and T13 runs above. In those files every test took under 300 ms.
- In the other files, the slowest test is the one the reporter printed.

| file | result | duration | slowest test |
|---|---|---|---|
| import/bulk/fr837-bulk-copies.test.ts (head, final run) | 40 passed | 21.6 s | MO1 1105 ms |
| (earlier run at the same code) | 40 passed | 13.2 s | A1 634 ms |
| fr837-working-copies.test.ts | 25 passed | 5.4 s | E3 2070 ms |
| capture/fr837-capture-copies.test.ts | 4 passed | 3.4 s | F2 490 ms |
| import/bulk/bulk.test.ts | 134 passed | 54.3 s | "keeps a batch tag and a batch collection…" 2450 ms |
| import/bulk/bulk-abandon.test.ts | 50 passed | 20.2 s | "a 200-item run leaves no abort listener…" 4922 ms |
| import/bulk/bulk-asked-to-wait.test.ts | 1 passed | 3.1 s | 669 ms |
| import/bulk/bulk-closing.test.ts | 2 passed | 4.0 s | 1018 ms |
| import/bulk/bulk.scale.test.ts (its own config) | 1 passed | 119 s | 116214 ms (the scale test; under its 120 s bound) |
| import/bulk/cancel-saved.test.ts | 4 passed | 4.2 s | 668 ms |
| import/bulk/disk-full.test.ts | 21 passed | 6.8 s | 548 ms |
| import/bulk/failure-cause.test.ts | 5 passed | 3.2 s | none over 300 ms |
| import/bulk/fr825-bulk-lock.test.ts | 6 passed | 4.8 s | "5. the batch's work folder…" 696 ms |
| import/bulk/readers-locked.test.ts | 4 passed | 4.0 s | 628 ms |
| import/bulk/space.test.ts | 18 passed | 10.2 s | 2411 ms |
| import/bulk/zotero-conflict.test.ts | 41 passed | 19.0 s | 916 ms |
| import/bulk/zotero-gone.test.ts | 26 passed | 15.1 s | 998 ms |
| import/device.test.ts | 14 passed, 14 skipped | 3.7 s | none over 300 ms |
| import/in-library.test.ts | 34 passed | 7.9 s | 563 ms |
| import/refman.test.ts | 148 passed | 56.5 s | "Zotero RDF: many items" 24917 ms |
| import/watch.test.ts | 149 passed | 166.6 s | W3 4208 ms |
| import/zotero-dry-run-journals.test.ts | 4 passed | 8.7 s | 2702 ms |
| import/zotero-local.test.ts | 85 passed | 38.4 s | Task 58, 3798 ms |
| import/zotero-sync.test.ts | 83 passed | 22.7 s | 3405 ms |
| import/zotero-web.test.ts | 99 passed | 15.0 s | 889 ms |
| import/zotero-web-files.scale.test.ts (its own config) | 1 passed | 319 s | 316235 ms (the scale test) |
| find/runner.test.ts | 350 passed | 78.6 s | R247 (d) 5396 ms |
| repo/date-zone.test.ts | 4 passed | 3.6 s | 522 ms |
| repo/source-wait-stop.test.ts | 9 passed | 6.4 s | 644 ms |
| repo/lock-mid-read.test.ts, only `-t "bulk\|seam counts"` | 6 passed, 38 skipped | 14.5 s | bulk.batchReport 2273 ms |
| `pnpm --filter @ao/library typecheck` | exit 0 | | log `FR849-typecheck.log` |

These files were chosen by a grep for `startBatch`, `resumeBatch`, `startZoteroWebImport`, `createBulkImport` and the like. The functions I changed are private to the Bulk Import run, which these files drive.

## Mutations (each alone, on the committed file, restored with `git -C … checkout -- packages/library/src/import/bulk/run.ts`)

| mutation (design F) | caught by | how |
|---|---|---|
| F2: (c)'s loop removed from `flush()` | T7 (1 failure) | assertion: `{one.pdf: true, …}` |
| F4: the owner check removed | T9 (1 failure) | assertion: item one stored without its file (`[]` instead of one asset) |
| F6: the helper call replaced by a plain `fsp.rm` of each path | T3 (1 failure) | assertion: the hard link does not read zeros |

Logs: `FR849-mut1.log`, `FR849-mut2.log`, `FR849-mut3.log`. After each restore, `git status --short` was empty.

## Deviations from the design or the rulings

1. **`dropItemCopies(item)` takes the item, not `(files, key)`.** It reads `item.files` inside its `try`. With the design's signature the argument was read in the run loop, outside any catch. `failure-cause.test.ts` ("an item whose import throws…") has an item whose `files` getter throws; that item already failed, and the read made the whole batch end `failed`. The method now never throws in that case either.
2. **FR-837's F1 assertion changed.**
   - It was `failedRms === 3`; it is now three distinct failing paths (`failedPaths.size === 3`).
   - The reason: when a stored entry's removal fails, the entry is tried once more at its final outcome, through (b) or (c). That makes 6 failed calls on the same 3 paths.
   - Nothing else in F1 changed, and the batch's answer is unchanged.
   - The design said only M2 would change, so this is a second existing test touched.
3. **T9's assertion of the "note".**
   - The design asks for the note "same file as another item in this batch" on item two. A failed item's line carries no notes. Its reason is the left-out file's reason, "The same file is already in the project." (`importItem`, `dropped[0].reason`), and the test asserts that.
   - Today, at this exact case (no reference metadata, only that file), the note text is read nowhere.
4. **T15's lock sentence.** The design asks that the batch end with "The project was locked during the import; unlock it and resume the batch.". The batch record of a locked encrypted project cannot be written, so after an unlock the report has no notes (seen at base). The test pins the lock's path the same way `bulk-abandon.test.ts` does: state `failed`, no failed items, and the debug line naming `ProjectLockedError`.
5. **T10 and T16 hold at the batch's own removal of the work folder, not at a later photo's store.**
   - The Zotero stand-in lists the newest item first. A photo added for run 2 therefore comes BEFORE the unchanged item, and a hold at its store would come too early.
   - The tests instead walk the work folder in the `rm` hook, just before `cleanup()` removes it. They take the last such call, because `ensureWorkDir` also calls `rm` first.
   - Run 2 uses `full: true` so that the unchanged item is listed at all (with `since`, nothing would be listed).
6. **T11 suspends rather than pauses.** It suspends (`h.suspend()`) after a's store, then resumes with `resumeBatch`. A plain pause keeps the same run and does not unpack again. The design's "paused in a's afterEach" is met by a suspend that takes effect right after a.
7. **T2, T8, T13 passed at the base.** The design expected them to fail first; only T9, T12, T15 and T16 were named as pins. They are guards against the design's mutations: T2 against overwriting always, T8 against shredding the resolved path, T13 against letting an error out. They could not fail at the base, which removed nothing at a final outcome.
8. **Process slip.** I sent three test commands in one batch. `lock-mid-read.test.ts` ran past the tool's 10-minute limit and was moved to the background, and two other single-file runs (source-wait-stop, fr837-bulk-copies) then ran beside it.
   - I stopped that background run. Its partial log is `FR849-32-lockmidread.log`.
   - An earlier plan in this repository says the whole file runs longer than the limit. I then ran only its bulk rows (`-t "bulk|seam counts"`).
   - Both runs that overlapped passed, and the fr837-bulk-copies file had passed alone before with the same code apart from the signature change in deviation 1.
9. The `pnpm install` log was written to the scratchpad's root (`…/scratchpad/fr849-install.log`), not to `b27/`.

## Not built
- FR-850 (R918 2); FR-854, a destroyed file still in the batch's duplicate map (R918 3); FR-855, the residuals left plain (R918 4); FR-856, the lost group (R918 6). All are for the coordinator's list.
- No behaviour test for the `cutAtLock` early return (see above).

## Uncertain
- A second removal attempt for a stored item whose first removal failed (deviation 2) is harmless as far as I can see, but it is a behaviour the design did not foresee.
- T16 depends on the Zotero Web adapter making the attachment's folder with `fs/promises` `mkdir` before the download. If that changes, the hook would register nothing and T16 would fail by assertion, not hide the fault.
- The whole of `repo/lock-mid-read.test.ts` was not run to its end (it is longer than the limit).
- Another `vitest run` process, not started by me (`sh -c vitest run`), was running on the machine at the same time. I left it alone.

## State of the worktree
`git -C /home/user/AlexandrineOxiana/.claude/worktrees/fr-833 status --short` is empty at head 7d11494.
