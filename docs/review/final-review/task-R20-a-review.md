# Round 20, batch A: review (FR-784, FR-785)

Worktree `.claude/worktrees/kg-1`, branch `r20-a-engine`, range `ed9d4b6..677779c` (five commits). Probes were added to `txn-temp-sweep.test.ts` and `recovery-code.test.ts` for the run only and then restored with `git checkout`. Mutations were restored the same way. `git status --short` is empty. Nothing was committed or pushed, and no permission check refused anything.

## Verdict: READY WITH FIXES

The code does what the rulings ask, and its tests fail when it is broken. Two findings need the coordinator. I1 shows that a premise of the R736 ruling is false. I2 is an older exposure, in the same class as the one this batch closes, that the batch leaves open.

## Important

**I1. A leftover that cannot be removed leaves the project stuck, and the person has no way out. The report says "the existing close (R509) remains"; that is false.**
- Where: `repo/txn.ts:692-696` (a failed sweep sets `stepFailed` with no cause). `@ao/shared` `incompleteRollbackOf` turns `stepFailed` with no cause into `"try-again"`. `CLOSABLE_ROLLBACK` is `{"lost","unconfirmed"}` (`packages/shared/src/api/interrupted-changes.ts:81`).
- What happens: as long as the leftover cannot be removed, the change can never be closed, and rolling it back fails again every time.
- How I know: a probe planted a kill leftover and set `seams.failLook` on it, then reopened.
  - `pendingWrites()` returned `rollback:"try-again", canClose:false`.
  - `closePendingWrite` was refused with *"Only a change that can never be undone completely can be closed as it is; this one can still be rolled back."*
  - `resolvePendingWrite(…, "roll-back")` was refused with *"The change could not be undone completely: a step failed. The choice is recorded; try again, or reopen the library."*
  - The banner says "Changes to P are off until it is undone. Choose “Resolve…” to try again."
- Before this batch, the same roll-back completed.
- How likely: rare. The temporary file has to resist an unlink: the folder was made read-only after the kill, a file locked in Finder (`uchg`), or a `readdir` or `realpath` of a named folder failing with EACCES or EIO. But in that case the dead end is total.
- The ruling "a failed removal is a failed step" was accepted on the report's word that the close remains. The code shows that the close does not remain.
- Smallest fix, for the coordinator to choose one:
  - (a) Make the leftover sweep in `undoEntries` best effort. The leftover stays and is tried again at the next roll-back that names it.
  - (b) Keep `stepFailed`, but let the close accept a change whose only failed step is the sweep. Today a failed sweep is a step with no cause, so it cannot be told apart from other failed steps. It would need a cause kind of its own, which means a shared type and words.
- I recommend (a).

**I2 (older than this batch, outside its diff). After a new recovery code, `Backups/backups-manifest.json` inside the library still holds the old recovery wrapping and passphrase wrapping of the same project key.**
- Where: `export/backup.ts:290, 1344` (the backup entry's `keyFile`), and at `:707`, the current key file when the manifest is rebuilt.
- How I know: a probe made `backupProject`, then `issueRecoveryCode`, then asserted that `opens(pid, oldCode)` was false. `unwrapWithRecovery(manifest.backups[0].keyFile.recovery, oldCode)` still returned the 32-byte project key, which is the live project's key, because a new code never changes the key.
- Automatic daily backups are on by default (`backup.ts:75`), so almost every encrypted project has such an entry until retention prunes it. This is exactly the exposure R736 3 closes for `<key file>.tmp-*`. It is larger and lasts longer.
- `recovery-code.test.ts:471` asserts by design (R91/R92) that an old backup opens with the old code. That needs a ruling, not a quiet fix.
- Options:
  - re-wrap, or drop, the `recovery` wrapping in the manifest entries when a new code is issued;
  - or accept it in writing.
- `backups-state.json`'s pending `entry` holds the same while a backup is in flight. That one is transient.

## Minor (4)

1. **`txn.ts` (`removeTempFilesNamed`): the real-path containment check is untested, and the probed paths never reach it.**
   - Mutation: I removed `|| !dir.startsWith(realRoot + sep)`. `txn-temp-sweep` (10) and `rollback-hand-put` (42) still pass.
   - Probes: I replaced the destination's folder with a link to a folder outside the library (P2a), and with a link to another folder inside the root (P2b). In both cases the open refuses the marker as `invalid-txn-marker` before any undo. The leftover stays in both places, and the marker is kept.
   - So the check is defence in depth that no test covers. Add a unit test, or a comment saying which path it guards.
2. **`extract/exif.ts:16-17`: the comment "A stop (a lock, a close, a cancel) still lets go of the read at once" is true only for reads of source files.** The report itself shows it is false for `import/proxies.ts:343`, `export/project-export.ts:610` and `find/file-check.ts:470`. Write "a stop still lets go of a source file's read at once".
3. **`txn.ts` (`removeTempFilesNamed`): it reads the folder once per named destination, so a change that created n files in one folder reads that folder n times (n²).** This is proportional to the change, not to the library, so the brief's rule holds. Group the destinations by folder.
4. **The rule "a roll-back never deletes a file that is not its own" (R519) now has an exception by name.** A file named `<destination>.tmp-<16 lowercase hex>` is taken as the app's own. How far-fetched: for a created destination the name is new and made by the app, so only a copy of the app's own leftover can match it. For a replaced file (`source.json`, `project.json`), the person would have to type that exact name. The hand-put tests need no change, since they plant at destination paths. Record the exception in the ledger line or in the doc comment of `undoEntries`.

## The points of the dispatch

1. **An abandoned copy that is released after the roll-back** (probe P1, through the same seam `copy-abandon.test.ts` uses):
   - Setup: `addOriginalAsset` into an existing `original/`, held at `sourceTest.before("copy")`, with a manual clock. The stop is asked and the clock fires. The change rejects with `SourceAbandonedError` and is rolled back in-process, with no marker and no warning.
   - I took a full walk of the library, then released the hold and waited 20 turns. The held seam did continue. The walk afterwards was identical: no file at the destination, no `.tmp-`, nothing in `original/` but the first file, no unhandled rejection. A later `addOriginalAsset` then worked.
   - Why, by reading: `copyFileAtomic` removes its own temporary file before it rejects (`atomic.ts:256` first catch; `:322` stream catch). The roll-back's sweep runs after that rejection, so it finds nothing. A late answer reaches only a destroyed stream, or `onLate` (which closes a handle). Nothing writes after the reject.
2. **What may be removed.**
   - Only regular files (`lstat`). A link and a folder stay, and a link's target is untouched (`txn-temp-sweep.test.ts:178`; `atomic.test.ts:105`).
   - Look-alikes with 8 hex, 17 hex or upper-case hex stay. The writer makes lowercase hex (`Buffer#toString("hex")`) and the predicate accepts only lowercase, so they agree.
   - For a linked destination folder, see Minor 1.
   - Mutation: the writer alone changed to `randomBytes(9)`. 7 of 10 tests failed in `txn-temp-sweep` and 2 in `atomic.test`.
3. **A file the person put there by hand:** see Minor 4. These ran unchanged and green: `rollback-hand-put` 42, `rollback-own-writes` 14, `rollback-rerun` 30, `rollback-words` 20, `txn-completion` 9, `pending-writes` 22, `pending-writes-close` 14.
4. **A failed removal at the open:** see I1. ENOENT counts as done: a missing folder at `realpath` or `readdir` is skipped, and ENOENT at `lstat` or `unlink` is ignored.
5. **The crash seam (`atomic.ts:32`):** it leaves the temporary file only when `NODE_ENV === "test"` and the error is a `SimulatedCrash`. It acts only in the first catch, where the only thing that can throw it is the test-only `sourceTest.before` seam. In product code, `SimulatedCrash` is thrown only from seams that are test-only (`maybeCrash`, `backup.ts:183`, `audit-store.ts:214`, `attention.ts:379`, `reconnect.ts:1215`), and none of them is inside this try. Every other failure still removes the temporary file, including every failure in the stream catch. Mutation (`killedThere` always true): 2 tests failed.
6. **The library root's fixed names:** the reading holds.
   - `library.json` is written by `openLibrary` (`library.ts:357`) before `openRepo`, and by a move's split only to the OLD root.
   - `tags.json` and `recovery-warnings.json` are written only through a Repo, and none exists yet. `keepRecoveryWarnings` runs after the sweep.
   - A process that is refused the lock writes only `.lock`, which is not swept.
   - A read-only open sweeps nothing. A failure stays silent (`.catch(() => {})`).
   - Mutation (dropping `library.json` from the list): 3 tests failed.
7. **The key files.**
   - **(a)** The exposure test is real. It unwraps the planted copy with the code the act then revokes, and asserts afterwards that the code no longer opens the project.
   - **(b) The list of writers is complete.** A search of `keys/`, `project-key`, `KEY_FILE_MODE` and `STAGED_KEY_FILE` gives:
     - `projects.ts:157`, into a fresh staging folder;
     - `:392`, the staged file inside the marker;
     - `:432` (`activateStaged`, inside the queue turn);
     - `:487-488` (at the open, before any Repo).
     Restore and backup only read the key file. No two writers can run at once.
   - **(b) Crash points.** R141's crash-point tests pass unchanged (31/31). For each of the 8 crash points I planted leftovers beside both key files and opened writably:
     - `before-marker-delete`, `recovery-before-activate`, `recovery-mid-activate`: both leftovers are removed.
     - `before-changes`, `before-audit`, `torn-audit`: the marker's roll-back removes the staged file's leftover, and `project-key.json.tmp-*` stays.
     - `recovery-before-stage`, `recovery-after-activate`: both stay.
     A kill can leave none of these remaining files at those points. A temporary file holds the bytes being written, and the active file is not written before the commit. The next new code removes them before it writes anything.
   - Mutations:
     - removing the "before" sweep of `issueRecoveryCode`: 1 test failed;
     - the "after" sweeps: no product case reaches them, so no test can fail. A leftover can come only from a kill, and `writeFileAtomic` cleans up its own failures.
   - **(c) Other places where an old wrapping stays after a new code:**
     - **The marker's backup copy** (`.tmp/txn-<id>.orig-<n>`): it exists only when an older staged file is replaced. That file holds a wrapping that was never active, or the same new one. It goes when the marker goes (`removeMarker`), or at the next open's committed recovery.
     - **A temporary file of that backup copy:** removed by the open's sweep once the marker is gone (`isOrphanScratchTemp`).
     - **The staged `project-key.next.json`:** removed by the activation. When it is left (ActivationIncomplete, or unverifiable), it holds the NEW wrapping.
     - **The replaced `project-key.json`:** gone by the rename.
     - **Backups:** `Backups/backups-manifest.json` keeps the old wrapping in clear JSON until retention prunes the entry, so the revoked code opens the live project. That is I2. The `.enc` archives hold the key file under the project key. `backups-state.json` holds it while a backup is pending.
     - **Outside the library:** a moved library's old copy keeps its key files until the person confirms its removal.
8. **exiftool's 120 s:**
   - It is one constant (`exif.ts:18`) and is passed to the pool (`:23`).
   - Nothing else counts on 30 s. `watch.test.ts` fakes only `Date`. The tests that make their own `ExifTool` set no limit. `e2e/import.spec.ts:461` has its own 30 s instance for building fixtures, separate from the product's. `end-process.ts` does not wait for exiftool.
   - On the comment, see Minor 2.
9. **Runs** (single files at `nice -n 10`):

   | File | Tests passed |
   |---|---|
   | rollback-hand-put | 42 |
   | rollback-own-writes | 14 |
   | rollback-rerun | 30 |
   | rollback-words | 20 |
   | txn-completion | 9 |
   | pending-writes | 22 |
   | pending-writes-close | 14 |
   | repo/repo | 61 |
   | library | 35 |
   | job-journal | 28 |
   | job-journal-temp | 1 |
   | job-journal-paths | 25 |
   | fs/atomic | 25 |
   | fs/atomic-abandon | 10 |
   | repo/copy-abandon | 9 |
   | repo/recovery-code | 31 |
   | repo/txn-temp-sweep | 10 |
   | extract/exif-limit | 1 |
   | **import/watch** | **144** |
   | **import/bulk/bulk** | **103** |

   `import/watch` and `import/bulk/bulk` are the two the report did not run. `pnpm --filter @ao/library typecheck` found no errors.
10. **The three most important tests, each proven by mutation:**
    - `txn-temp-sweep.test.ts:163` fails when the writer's length changes, as do the other roll-back sweep tests;
    - `txn-temp-sweep.test.ts:303` fails when `library.json` is dropped from the list;
    - `recovery-code.test.ts:523` fails when the "before" sweep is removed.

## Not checked

- A real Mac, which a test here cannot show:
  - `chflags uchg`, and TCC (EPERM), on a leftover;
  - APFS against HFS+ name normalisation for a destination with accents. On HFS+ a name mismatch would only leave the leftover, which is a safe failure.
- A real kill of the service in the middle of a copy. The seam stands in for it.
- I could not make a leftover un-removable through real permissions, because the tests run as root. I used the `failLook` seam instead.

## Second look (after 5586a0d)

The range is `677779c..5586a0d` (six commits). Probes and mutations were restored with `git checkout`. `git status --short` is empty and nothing was committed.

### Verdict: READY

No new Critical or Important. Two new Minors, both in the words of the screen.

### What holds (each checked by my own probe or mutation)

1. **I1 is mended.**
   - **At the open:** a probe planted a kill leftover, set `failLook` on it and reopened.
     - There is no marker, `pendingWrites()` is `[]`, and the only warning is the plain "a change interrupted before it was audited was rolled back (transaction …)": no `rollback` state, no causes, no file name.
     - The leftover stays.
     - The project then takes a new `addOriginalAsset`.
   - **In the same process:** an in-process failed change in the same folder, with the look still failing, rolls back with no marker and does not hold the project.
   - **Real errors:** in a unit probe I mocked `node:fs/promises` to throw:
     - EACCES on `readdir`;
     - EIO on `realpath`;
     - EACCES on `lstat`;
     - EACCES on `unlink`;
     - EIO on `unlink`.
     In every case `undoEntries` returns `{ok:true, causes:[]}`. The other named folder is still swept, a folder that is gone is skipped, nothing hangs and nothing is said.
   - **A real undo step still fails:** EACCES on `lstat` of a CREATED file gives `{ok:false, causes:[{kind:"could-not-look"}]}`. Best effort covers only the sweep: `txn.ts:695` drops the result of `removeTempFilesNamed` and nothing else.
   - The leftover goes at a later roll-back that names it (`txn-temp-sweep.test.ts`, the new second test).
2. **Grouping by folder.**
   - In the probe, destinations in two folders and one in a folder that is gone remove the same files as before.
   - A destination directly in the root (folder `""`) is skipped, as before.
   - Mutation: dropping the last folder from the loop failed 2 of 2 unit tests and 6 of 11 tests in `txn-temp-sweep`.
3. **The containment test:** with `!dir.startsWith(realRoot + sep)` removed, the unit test "resolves outside … left alone" fails.
4. **Key files:** `projects.ts`, `repo.ts` and `recovery-code.test.ts` are unchanged in this range. The sweep is still strict: `removeTempFilesOf` → `removeTempFilesIn` still throws the first failure. `recovery-code` passes 31/31.
5. **The sentence:**
   - It is defined once (`NewRecoveryCode.tsx:178`) and shown in both places where the old one was: the confirm step (`:210`, followed by " Keep the old code if you keep those backups.") and the code step (`:201`).
   - Nothing else quotes it: no other place in `apps/`, `packages/shared`, the command line or `e2e/` has it, and under `docs/` only the R743 ledger line does.
   - The tests assert both places exactly with `getByText` (full string).
6. **Runs** (single files at `nice -n 10`):

   | File | Tests passed |
   |---|---|
   | txn-temp-sweep | 11 |
   | txn-temp-sweep-unit | 2 |
   | atomic | 25 |
   | rollback-hand-put | 42 |
   | rollback-own-writes | 14 |
   | rollback-rerun | 30 |
   | rollback-words | 20 |
   | txn-completion | 9 |
   | pending-writes | 22 |
   | pending-writes-close | 14 |
   | recovery-code | 31 |
   | repo | 61 |
   | copy-abandon | 9 |
   | ui `NewRecoveryCode` | 12 |

   The typecheck of `@ao/library` and `@ao/ui` found no errors.

### New Minors (2)

- **m5, `NewRecoveryCode.tsx:199` and `:208`: two absolute statements now sit beside a sentence that says otherwise.**
  - Step 1 says "The current recovery code stops working for this project". The code step says "The old recovery code no longer works."
  - Next to them, the new sentence says that the old code plus such a backup "could still read this project".
  - Read together they are true only if "works" means "unlocks the project in the app". Literally, they contradict each other.
  - Smallest fix: "…no longer unlocks this project in the app" (or "…stops unlocking this project").
- **m6, `NewRecoveryCode.tsx:179`: "a copy of such a backup" understates.**
  - The old wrapping lies in clear in `Backups/backups-manifest.json` inside the library folder (I2). Someone with a copy of the library folder and the old code can read the project, even if every backup archive is gone.
  - A person who deletes their copied backups may think they are safe.
  - "Including what you add later" also needs the project's later files, not only the backup.
  - For FR-788, or a wording such as "…someone who has the old recovery code and a copy of such a backup, or of this library's folder, could still read this project".
