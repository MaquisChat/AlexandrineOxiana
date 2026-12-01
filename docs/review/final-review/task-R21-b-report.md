# Round 21, batch B — report (FR-682, FR-729 leftover, FR-743)

Worktree `.claude/worktrees/kg-2`, branch `r21-b-move-restore`, base 7a7125e. Three commits, one per item, not pushed:
- 51eb8af FR-743
- f7a0879 FR-729
- ccb8329 FR-682 (head)

`git status --short` is empty. Nothing was refused by a permission check. No scratch files were made in shared folders.

## FR-743: a restore names the files it leaves out on a verified record

**What I found.** The restore's audit entry (`packages/library/src/repo/restore.ts`, `project.restored`) names the files it left out on UNVERIFIED records, as `destroyedUnverifiedAssetIds`. It names them by the copy's asset ids only. It gives only a count (`leftOutDestroyed`) of the files left out on a verified record. Existing audit entries name files by asset id, not by path: `retention.destroy`'s `destroyedAssets` is "ids only: no file name, no fingerprint" (repo/destroy.ts:16). These ids are written in the clear in encrypted projects too, because the log must be checkable while the project is locked. The new field follows that: ids only and no sealing, exactly like `destroyedUnverifiedAssetIds`.

**What I built.**
- `repo/restore.ts:652-666, ~830`: a new field, `destroyedVerifiedAssetIds`.
  - It holds the copy's ids of the files this restore left out on a verified record.
  - It also carries the files that an earlier restore in the backup's own log had named that way (mapped to the new ids), as is already done for the unverified ones.
  - It is **always written, an empty list too**, so that an entry of the new form can be told from an older one.
- `export/project-export.ts:195-258`, `destroyedBasis`:
  - A file named in `destroyedVerifiedAssetIds` gets the verified sentence.
  - `verifiedLeftOutUntil` (the FR-732 (3) window) now counts only restore entries that left files out on a verified record **without** naming them (older entries). A false-dated unverified file of a count-only restore inside the window is no longer called verified, because the later named restore stands only for the files it names.
  - Where **every** restore entry in the log names its files both ways, a file matched only by the moment of a destruction recorded before a restore was left out by none of them. It gets the own-rule sentence: it was destroyed before the backup by the project's own rule.
  - Wherever any entry is of an older form, the existing logic runs unchanged.

**Sentences.** No new or changed sentence. These existing sentences are now chosen in more cases:
- "1 file was destroyed under the project's retention rule and is not included." (own rule)
- "1 file is not included. It was left out when this project was restored from a backup, because records the app could not verify name it as destroyed." (restoredUnverified)

Older count-only entries keep today's words exactly, including FR-724's hedged sentence.

**Tests** (`export/restore-governed.test.ts`, new, inside the FR-410 describe). The first four failed before the mend: the field was missing, and the window gave `[TWO_VERIFIED]`.
- "FR-743: the restore's entry names, by the copy's ids alone, …" (an empty list for a plain restore).
- "FR-743: after a restore recorded by an older version, a file left out on false-dated unverified records inside the window …": the entry's exact window, with false-dated bystander evidence.
- "FR-743: the same window in an encrypted project": ids in the clear, no file name in the entry, same notes.
- "FR-743: a file the project destroyed under its own rule before the backup is said to be so …": own rule, after a second restore too. After the entry is rewritten to the older form, the hedged sentence comes back.
- "FR-743: the same window where the later restore's entry is of the older form too": a guard. It passed before and after and gives today's words, `TWO_VERIFIED`.

**Existing tests changed** (all in `restore-governed.test.ts`), each because this item changes what is true:
- "a file destroyed before the backup was made …" (FR-724) and "S-M1 (R484 j), probe P1 …": expected `SAME_CONTENT`, now `OWN_RULE`. The restore entry now proves no restore left the file out. The titles were reworded to match.
- "FR-724: a file of the backup with the same bytes …": expected `TWO_SAME_CONTENT`, now `[OWN_RULE, RESTORED_VERIFIED]`. I added a check that with the entry rewritten to the older form, `TWO_SAME_CONTENT` comes back.
- "S-M2 (R484 k)", "FR-732 (3)", "M1": their rewrite to "an entry as an older version wrote it" now also deletes `destroyedVerifiedAssetIds`, which such an entry never had. Their expectations are unchanged.

**The two "also here" points: not mended, left as they are.**
- **M3** (a count-only restore's unverified file whose claimed moment equals a verified destruction gets the hedged "same content" sentence): a pure sentence change cannot fix it. Sending moment matches below a count-only entry to the unverified sentence would mislabel files the project really destroyed before that restore. Telling the two apart needs the new record, which older entries lack.
- **R512's dates** (several losses read as if one computer found each; another computer's date is left out of this computer's note): this would need new sentence forms, so it is a decision about wording, not a fix that needs no new record. Not done.

## FR-729 (the open part): a split move copied the kept warnings' file to both sides

**What I found.**
- The file is `<Library>/recovery-warnings.json`: `{formatVersion:1, warnings:[{id, kind, projectId, at, rollback?}]}` (repo/kept-warnings.ts).
- Each warning names one project by `projectId`.
- A split copied the whole file to the new place and left it whole at the old one, because the file is not among `SHARED_DERIVED`.

**What I built** (`move.ts`):
- In a split, the file is skipped by the walk (move.ts:534).
- `keptWarningsSplit` (move.ts:621) divides the file:
  - Readable warnings of known kinds that name a moved project are written at the new place (move.ts, the `made` files).
  - These are re-derived from the source and compared at the verification, and recorded in the move's hashes.
  - When the old copy is marked (mark-old, move.ts:1402), the old file is rewritten without them, through `oldWrite`, which now also allows this file. This is idempotent on resume.
- What stays with the old library: a warning naming a project that stayed, one naming no project, one another build wrote (any kind this build cannot read), a damaged file, and a file of a later format. Nothing is in both libraries.
- If no warning names a moved project, nothing is written at the new place and the old file is untouched.
- A whole move is unchanged.
- `finishMoveAt`'s informational `oldWhole` check treats the written-at-destination files as "present" (`SPLIT_MADE`, move.ts:1180).

**Tests** (`move.test.ts`, describe "FR-729 …"). The four split tests failed before the mend; the whole-move one is a guard.
- Moved, stayed, no-project and other-build warnings, each to the right library, and each library shows its own.
- Deleting the old copy keeps the remaining library's warnings.
- No moved warning: no file at the new place, and the old file is byte-for-byte unchanged.
- A damaged file and a later-format file stay with the old library only. A damaged one is set aside in the old library's `.tmp` by the remaining library's own opening during the split's audit step; this is existing behaviour of every writable opening, and the content is kept there.
- A whole move carries the file as it is.

No new sentence.

## FR-682: a split move left the moved projects' backups behind

**The facts.**
- One backup is one file per project and time: `Backups/<project> - backup - modified <YYYY-MM-DD HHmm>.zip[.enc]` (export/backup.ts:146). Inside it is `backup.json` naming the project.
- The sidecar `Backups/backups-manifest.json` lists all projects' backups, each with its `projectId`.
- `Backups/backups-state.json` holds `owners` (file to project) and, per project, failures, pending backups or prunes, destruction notes and retries.
- So **a backup belongs to exactly one project**, but the manifest and the state file are shared by the whole library.
- Before this change, a split skipped `Backups` entirely (`SHARED_DERIVED`), so the moved projects' backups stayed at the old place and were outside "Delete the old copy". A whole move copied and verified everything.

**What I built** (the brief's first branch; `move.ts:565 backupsSplit`):
- A backup moves with its project when its manifest entry names a moved project, or, where the manifest does not list it, its state `owners` entry does. This is the same owner rule as retention's look into old copies.
- Moved backups are copied and verified like every file, and recorded in the move's hashes.
- At the new place:
  - A manifest is written listing only those backups and their unresolved names. None is written if the old manifest cannot be read; the new library then rebuilds its own from the backups, as for a missing one.
  - A state file is written with the moved backups' owners and the moved projects' failures, destruction notes, retries and old-copy notes.
  - Both are re-derived and compared at the verification.
- A backup whose project cannot be told stays at the old place.
- The old place is not changed by the move.
- "Delete the old copy" (move.ts:1694) now also deletes, in a split, the backup-named files under `Backups/` that the move verified, each only while it still matches. A changed one is kept and reported in `kept`.
- Governance: the move already evaluates each project's residency for the destination. Backups use the same `residencyProblem`; I read the engine's `move` and `fullCopy`. A project refused there is refused or excluded, and its backups do not go.
- The plan's count: `planMove` already counts every file of the library, backups included (it is not split-aware), so the count it shows needs no change. The result's `fileCount` now includes the moved backups and the written files.
- The move's roll-back when it is given up: there is no such roll-back in this base. That is batch A's engine roll-back and is not in 7a7125e. Nothing was done here; batch A's roll-back must include `Backups/<moved>` and the written files if it removes what a split copied.

**Tests** (`move.test.ts`, describe "FR-682 …"). Three failed before the mend; the stray-backup and whole-move tests are guards.
- Split of A out of {A, B}, each with backups: A's backups are at the new place byte for byte; the manifest and state there name A only; the old place is unchanged; the new library lists A's backups; "Delete the old copy" removes A's and keeps B's; the audit `filesDeleted` counts them.
- A moved backup changed at the old place is kept by delete.
- A backup with no manifest entry and no owner is neither moved nor deleted.
- Governance: HIPAA B into OneDrive is refused; with B excluded, only A's backups go.
- A whole move is unchanged.

**Existing test changed.** `retention-old-copies.test.ts`, "P5 (R409 c) …" asserted the defect itself: the backup was left behind, and the warning stayed after "Delete the old copy". It now:
- asserts the backup went with the project;
- changes the old copy's backup by hand so that delete keeps it, which keeps the test's R409 (c) point: a backup left at the old place holds the warning until it is gone;
- asserts that the only amendment is the new place's removal of the moved backup (it held the destroyed file), and that no amendment records the old copy.

The title was reworded.

No new sentence.

## Every researcher-visible sentence new or changed
None.

## NEEDS A RULING
None blocking. Two choices of mine for the coordinator to confirm:
1. **FR-682, a moved project's backup or prune still in progress** (`pending` in the state file) stays with the old place's state, and its temporary file is not moved. This is rare, because pending work is settled when the library opens. Options: (a) leave as built; (b) refuse a split while a moved project has pending backup work. I recommend (a), and listing it.
2. **FR-682, after "Delete the old copy"** the remaining library's manifest and state still list the moved backups, whose files are now gone. They belong to projects that library does not hold, so nothing shows them. Rewriting them would mean writing the remaining library's Backups bookkeeping from the move. I recommend listing it, not building it.

## Found in the code that the brief did not expect
- A split's `.tmp` trash and `.cache` still stay behind. That is not in scope; R409 c covers the trash for whole moves.
- FR-743's always-written empty list makes every new restore entry slightly longer. It is needed so that "names nothing" can be told from "an older entry".

## Runs (last summary line of each)
- `@ao/library` restore-governed.test.ts: Tests 77 passed (77)
- move.test.ts: Tests 163 passed (163)
- retention-old-copies.test.ts: 40 passed (40)
- device-and-old-copies.test.ts: 18 passed
- reconnect.test.ts: 58 passed
- repo/kept-warnings.test.ts: 13 passed
- retention.test.ts: 23 passed
- export/backup-governed.test.ts: 23 passed
- export/backup.test.ts: 23 passed
- export/backup-r138.test.ts: 20 passed
- project-export.test.ts: 20 passed
- project-export-anchors-locked.test.ts: 2 passed
- project-export-read-fails.test.ts: 4 passed
- closed-reads.test.ts: 3 passed
- restore-lock-state.test.ts: 15 passed
- retention-restore.test.ts: 9 passed
- repo/restore-sealed-purposes.test.ts: 12 passed
- `@ao/library-service` move-finish.test.ts: 48 passed; device-notices.test.ts: 17 passed; server.test.ts: 166 passed, 1 skipped
- `pnpm --filter @ao/library typecheck`: clean

## Fix round (R772)

A fresh implementer, on `r21-b-move-restore` in `.claude/worktrees/kg-2`, from ccb8329. One commit per finding, not pushed:
- 2d13d46 I1
- 100b364 M2
- e5f9587 M3
- d074d87 M4
- ff1f655 M1 (head)

`git status --short` is empty. Nothing was refused by a permission check. My only scratch files were two patch files in my own session scratchpad, removed by exact name.

### I1: a torn Backups manifest or state file at the old place stopped every split move
- **What changed:** `packages/library/src/move.ts:553`, `readJsonMaybe`. It now ends in `.catch(() => undefined)`, so a parse error is treated like an absent file, as the comment already promised.
- **Tests** (`move.test.ts`, FR-682 describe, helper `tornSplit` at :2513). Both failed first with `SyntaxError: Expected property name or '}' in JSON at position 2` thrown at move.ts:552.
  - "R772 I1: a torn Backups manifest at the old place does not stop the split …" (:2533). A's backups go through the state's `owners`. No manifest is written at the new place. The new library lists A's backups after its own rebuild. "Delete the old copy" removes A's backups and keeps B's.
  - "R772 I1: a torn Backups state file at the old place does not stop the split …" (:2539). A's backups go through the manifest. No state file is written at the new place. The delete removes and keeps the same files.

### M2: P5 made exact
- **What changed:** `retention-old-copies.test.ts:420-425`. P5 now asserts exactly one amendment. Its `backups.removed` names `Backups/<the moved backup>` at the new place, and it carries no `oldCopies`.
- **Did it fail first?** No. This tightens the test of behaviour that was already right, so it passed once my own first draft was corrected (I had expected a bare file name, but the amendment names the file relative to the library).
- **The first report's sentence, corrected:** "It now asserts that there is exactly one amendment, the new place's removal of the moved backup (`backups.removed` = `Backups/<that backup>`), and that it records nothing of the old copy." The first report said "the only amendment"; the test only checked that no amendment carried `oldCopies`.

### M3: the ordinary R409 (c) case is tested
- **Test:** `retention-old-copies.test.ts:432`, "P5b (R772 M3): …". The steps:
  - a split move, with the staying project's backup next to the moved one;
  - a destruction at the new place, which raises the warning;
  - "Delete the old copy": nothing is kept, the verified old backup is gone and the staying project's backup is still there;
  - the warning has ended;
  - the certificate's `oldCopies.status` is "deleted";
  - exactly two amendments: [0] `backups.removed` = `Backups/<moved backup>`, and [1] `oldCopies: { removed: [{ movedAt }], status: "deleted" }`.
- **Did it fail first?** No. It guards behaviour that already works. To prove it guards anything, I made a mutation: `movedBackup` in `deleteOldCopy` always false. P5b then failed ("expected true to be false": the old backup was still there). The file was restored with `git checkout`.

### M4: backups that cannot be matched to a project are now reported
- **What changed:**
  - `move.ts:564`: a new read-only helper, `backupOwnersAt(root)`. It finds each backup's project by the manifest entry, or else by the state's `owners`; a torn file counts as absent. It holds the code that `backupsSplit` used before, and `backupsSplit` (:589) now calls it. Behaviour is unchanged.
  - `move.ts:1782-1792` (`deleteOldCopy`, split only, after the deletions): it counts the backup-named regular files left in the old `Backups` that have no owner by either rule, and pushes one sentence into the `warnings` the result already carries. Nothing else is touched.
- **Where the researcher sees it:** the Move screen already appends `r.warnings` to "The old copy was deleted." (`packages/ui/src/screens/MoveLibrary.tsx:253`). The service passes the warnings through `scrubPaths`, and the sentence contains no path. The same warnings also go into the `library.old-copy-deleted` audit entry.
- **Tests** (`move.test.ts`). The first and third failed first with `expected [] to deeply equal [ Array(1) ]`.
  - "R772 M4: 'Delete the old copy' says that one backup it could not match …" (:2471). The singular sentence appears, and the file's bytes are still there afterwards.
  - "R772 M4: with every backup matched, 'Delete the old copy' says nothing of it" (:2482). This is a guard and passed before the change.
  - "R772 M4: two such backups are said in the plural form …" (:2489). One `.zip` and one `.zip.enc`: the plural sentence with "2", and both files are kept byte for byte.

### M1: stale entries in the remaining library's Backups bookkeeping after "Delete the old copy"
- **Which case is usual:** the remaining library is normally NOT open in this process. After a move, the service's single session is the library at its new place: `state.adopt(lib)` in the move route (`apps/library-service/src/routes/libraries.ts`, about :444). The remaining library is open in the service only if the researcher opened it before confirming the delete. The move's token stays valid for 15 minutes across opening another library.
- **(a) What was built:**
  - `deleteOldCopy` has a new option, `remainingRepo?: Repo` (`move.ts:1647`).
  - `deleteVerified` collects the names of the `Backups/<name>` files it actually unlinked (`move.ts:1755`).
  - After the deletion (`move.ts:1798-1806`), if the move was a split, `remainingRepo` is the library at the old root (same resolved root, a different library id from the moved one), and something was removed, it calls the new `forgetMovedAwayBackups(remainingRepo, names, rec.movedProjectIds)` (`export/backup.ts:1606`).
  - That function runs only in a library this computer holds for writing. It calls the existing `forgetMissingBackups`, which forgets only files that are really absent, through the library's manifest writer. Then, through `withState` (the state's own writer, in the manifest's queue), it drops the moved projects' `failures`, `undestroyed`, `destructionProblems`, `oldCopiesUndestroyed` and `retries` (`<id>:…`), only for projects that library does not hold. It writes nothing when there is nothing to drop.
  - `owners` are kept, as a prune keeps them.
  - A failure is swallowed: the bookkeeping only stays as it was, and there is no new sentence.
  - The move never writes these files itself.
- **Service** (`routes/libraries.ts:472-474`): the open session's repo is passed as both `destRepo` and `remainingRepo`. `deleteOldCopy` uses each only where it matches.
- **(b) Not built.** An at-open pass over the backups' bookkeeping does exist: `onProjectOpened(settlePending)`, `export/backup.ts` (the hook near the file's end). But it settles only `pending` records that the library itself wrote, and it has no way to know which backups a move deleted.
  - The names live only in this computer's record of the move (app config) and in the move's verified hashes. Neither is the library's own.
  - Giving the remaining library's next opening those names would need a new record. Either the move writes it into that library's state, which is forbidden, or a new rule infers the names (for example "every entry of a project this library does not hold whose file is gone"). Neither is one call into the existing pass.
  - So nothing was built for (b). In the usual case the stale manifest entries and the moved projects' state keys are left. Nothing lists them (`listBackups` lists only existing files, and prune and the destruction lists work per project), and a later backup of the same name replaces the entry. **The coordinator lists it.**
- **Tests.** Both (a) tests failed first: `move.test.ts` :2425 with the stale entries still in the manifest; the service test with two manifest entries where one was expected, seen with the route's `remainingRepo` taken out and then put back.
  - `move.test.ts:2425`, "R772 M1 (a): with the remaining library open here …". The moved backups are forgotten in the old manifest, and A's five keys are gone. B's manifest entries and B's keys are exactly as before. `owners` are unchanged. `listBackups` of B still lists B's backups.
  - `move.test.ts:2452`, "R772 M1: without the remaining library open here (the service's usual case), or given another library …". Passing the new place's repo as `remainingRepo` leaves the old manifest and state byte for byte unchanged. This is a guard and passed before the change.
  - `apps/library-service/src/move-finish.test.ts:570`, "R772 M1: after a split, with the library that stayed open in the service …". With the remaining library opened in the service and then delete-old, the old manifest lists only Kept's backup. With the service left at the new place (the usual case), the old manifest is byte for byte unchanged and still lists both.

### Sentences a researcher sees that are new, word for word
- "1 backup in the old library's Backups folder could not be matched to a project and was left where it is."
- "N backups in the old library's Backups folder could not be matched to a project and were left where they are." (N in digits)

Each appears only when the count is above zero, after "The old copy was deleted." on the Move screen. There are no other new or changed sentences.

### Existing tests changed
- `retention-old-copies.test.ts`, P5: the amendments assertion is now exact (M2). It is stricter, not looser.
- No other existing test was changed. The `backupsSplit` refactor into `backupOwnersAt` changes no behaviour, and all of move.test.ts passes.

### NEEDS A RULING
None. M1 (b) is listed above as not built, as R772 directs.

### Runs (single files, `nice -n 10`; last summary line)
- `@ao/library` move.test.ts: Tests 170 passed (170)
- retention-old-copies.test.ts: Tests 41 passed (41)
- export/restore-governed.test.ts: Tests 77 passed (77)
- export/backup.test.ts: 23 passed; export/backup-governed.test.ts: 23 passed; export/backup-r138.test.ts: 20 passed; retention.test.ts: 23 passed
- `@ao/library-service` move-finish.test.ts: Tests 49 passed (49); library-audit.test.ts: Tests 11 passed (11)
- `pnpm --filter @ao/library typecheck`: clean. The first run caught a type error in my M1 test helper, which I fixed before the commit.
- `pnpm --filter @ao/library-service typecheck`: clean
- `@ao/library-service` server.test.ts: Tests 166 passed | 1 skipped (167)
