# Round 21, batch B — review (FR-682, FR-729 leftover, FR-743)

Worktree `.claude/worktrees/kg-2`, branch `r21-b-move-restore`, range 7a7125e..ccb8329. Reviewer did not build it.

## Verdict: READY WITH FIXES

One Important fault (a split move cannot be made at all when the old place's Backups manifest or state file is damaged). One Minor that the coordinator asked about: I agree it is a fault this change creates, and it should be mended. Nothing loses or wrongly deletes a backup in any case I could build.

## Findings

### Important

**I1. A damaged `Backups/backups-manifest.json` or `backups-state.json` at the old place makes every split move fail with a raw JSON parse error.**
- Where: `packages/library/src/move.ts:552`. The parse error is thrown inside the success handler of `.then(ok, fail)`, so `fail` never catches it:
  `const readJsonMaybe = (p) => fsp.readFile(p, "utf8").then((t) => JSON.parse(t) as unknown, () => undefined);`
- Callers: `backupsSplit` (move.ts:569 and 571) runs it before the copy, and again at the verification through `splitExtras`.
- How I know: a probe made a split move of A out of {A, B}, both with backups, after writing `{ torn` into the old manifest. It failed with `SyntaxError: Expected property name or '}' in JSON at position 2`, thrown at move.ts:552 ← backupsSplit ← splitExtras ← executeMove.
- Why it matters:
  - The code's own comment promises the opposite: "none written where the old one cannot be read: the new library then makes its own".
  - A damaged manifest is a state the app is built to survive (R92 I2). Until something in that library happens to rebuild the manifest, the researcher cannot move projects out, and the message is not in plain words.
  - Nothing is written before the throw, so no data is at risk.
- With the one-line mend applied locally, the same probe passed:
  - A's backups moved through the state file's `owners`;
  - no manifest was written at the new place, and the new library listed both of A's backups after its own rebuild;
  - "Delete the old copy" removed A's backups and kept B's.
- Smallest fix: `fsp.readFile(p, "utf8").then((t) => JSON.parse(t) as unknown).catch(() => undefined)`. Add a test of a split with a torn manifest and one with a torn state file.

### Minor

**M1 (the implementer's "to confirm" 2; the coordinator calls it a fault, and I agree). After "Delete the old copy", the remaining library's `Backups/backups-manifest.json` and `backups-state.json` still list the moved backups, whose files are now gone.**
- How I know: probe P1 (an encrypted project moved, a plain one stayed).
  - After the delete, the old manifest still held both moved `.zip.enc` entries.
  - A new backup and a `pruneBackups(keep 1)` of the staying project then ran without error, and the stale entries were still there afterwards.
  - `listBackups` in the remaining library for the moved project's id returned 0.
- Effect today: nothing visible.
  - `listBackups` (backup.ts:736) lists only files that exist.
  - No service route lists the whole manifest.
  - Prune and the destruction lists work per project.
  - A later backup that takes the same name replaces the entry (`list`/`forget`, backup.ts:1602).
- Why it is still a fault: before this change, the old manifest and the disk agreed. Now the move deletes files that the remaining library's bookkeeping still names, and nothing ever clears them. The moved projects' `failures`, `undestroyed`, `destructionProblems`, `retries` and `oldCopiesUndestroyed` entries also remain in both libraries' state files.
- Smallest fix: in `deleteOldCopy` (move.ts:1694 ff.), collect the `Backups/<name>` files it actually unlinked. Then call the existing `forgetMissingBackups(remainingRepo, names)` (backup.ts:1590), which forgets only files that are really absent. The call goes through the remaining library's own writer:
  - when that library is open in this process, pass its repo in (the service holds it);
  - otherwise do it at the remaining library's next writable opening.
  - Do not write those files from the move directly: the remaining library may be open and writing them.

  Dropping the moved projects' keys from the old state can be done in the same pass.

**M2. P5 (`retention-old-copies.test.ts:416-421`) was loosened beyond what the report says.**
- The old assertion was `amendments toHaveLength(0)`.
- The new one only asserts that no amendment carries `oldCopies`. It accepts any number of amendments of any other kind.
- The report says it "asserts that the only amendment is the new place's removal of the moved backup". It does not.
- Fix: assert exactly one amendment, with `backups.removed` naming the moved backup at the new place.

**M3. No test covers the ordinary R409 (c) case that FR-682 now makes possible.** A split move; a destruction at the new place; "Delete the old copy" removes the verified old backup; the old-copies warning then ends.
- I proved by probe (P5b) that it works:
  - the certificate's `oldCopies.status` is "deleted";
  - two amendments: the backups removal, and the old copy removed;
  - the warning is gone right after the delete.
- It is untested, because P5 was turned into the "changed backup kept" case. Add it as a test.

**M4. A moved project's backup that "cannot be told" stays behind with no word to the researcher.**
- Such a backup has no manifest entry and no state owner, for example one that was unresolved when the manifest was rebuilt and has no owner on record.
- R409 (c) looks at the old place's Backups by key or by name (retention.ts:1279; `mine`), so it can still count that file as the moved project's old copy. "Delete the old copy" never removes it.
- The plan, the result and the delete say nothing about it. This is acceptable under the brief ("cannot be told: stays"), but it is not reported anywhere.
- Smallest: count such files in the delete's `warnings`. Otherwise list it.

## The implementer's two "to confirm" points
1. **A backup or prune in progress during the move.** It cannot run in the app.
   - The service's move route waits for in-flight changes, including a backup request: `inFlightMutating`, libraries.ts:318.
   - Once the plan is accepted, `quiesce` drains background work, including a running scheduled-backup pass (`drainWork`, state.ts:1432). It refuses the move with a 409 if that work does not stop.
   - No new pass starts while `startsHeld` (state.ts:2216).
   - A `pending` entry can therefore only come from a crash, and the library's opening settles it before the move.
   - If one did remain: its temporary file and pending record stay at the old place and are settled there, and the backup is not lost.

   Not a fault; (a) as built is right.
2. **The stale list after "Delete the old copy".** A fault; see M1.

## FR-682: where every backup is (probes, real runs under a temp root)
- **Plain split, A moved, B stayed, each with backups** (the implementer's test, re-run):
  - A's backups are at the new place byte for byte;
  - the manifest and state there name A only;
  - the old place is unchanged by the move;
  - "Delete the old copy" removes only A's (the move's verified hash, checked again before each unlink, move.ts:1717), and B's stay.
- **Encrypted moved project** (probe P1, B encrypted and moved, A stayed):
  - both `.zip.enc` copies are byte-equal at the new place and listed there;
  - `restoreBackup` of a moved sealed backup at the new place succeeds (the entry's `keyFile` goes with it);
  - delete removes exactly those two and A's stay.
- **Each copy is verified before anything is deleted:** extras are hashed source-to-destination in the same verification loop (move.ts:937-952), and recorded in the move's hashes. The old place is never written by the move for backups.
- **Copy interrupted** (probe P2: killed at the start of the verification, then a moved backup at the new place overwritten with "half"): the resume re-hashed it, copied it again byte for byte, and left the old Backups unchanged.
- **Interrupted after mark-old** (probe P4, `crashAfter: "mark-old"`, then `finishMoveAt`): finished; the warnings were divided once; the backups were at both places until the delete.
- **Same-named projects / a file of several projects / a whole-library backup:**
  - Ownership is by manifest `projectId`, else the state's `owners`, never by name (move.ts:573-576).
  - A backup holds one project (backup.ts:146; there is no library-wide backup).
  - A file in `Backups` the app did not write, or a link or folder, is skipped (the name pattern plus `lstat().isFile()`).
  - Delete's scope is the backup name pattern AND present in the move's hashes (move.ts:1694). A staying project's backup can be deleted only if the manifest or owners named a moved project as its owner. I could not construct that without editing the manifest by hand.
- **Governance:** only projects that passed `refuseUnaccepted` are moved, so their backups go only to a place their rules accept. The test is trivially true (B refused: nothing written; B excluded: only A's go); there is no backup-specific check to make.
- **A move given up:** there is no roll-back in this base (batch A). Nothing of the old place is changed before the delete, so there is nothing to lose. Batch A's roll-back must remove `Backups/<moved>` and the made files at the new place.

## FR-729: the warnings
- A warning naming a moved project, one naming a project that stayed, one naming none (`"*"`), and one of another build: each ends up in the right library, none in both, and each library shows its own (test, and probe P4 after a crash).
- One warning naming two projects cannot exist: `projectId` is one id (kept-warnings.ts).
- A damaged file or one of a later format stays with the old library only.
- A whole move carries the file unchanged.
- **Crash-safety:**
  - Both sides are written with `writeFileAtomic`.
  - Leftovers: at the new place, the move's resume removes temporary files of every expected path, made ones included (move.ts:870-873). At the old root, `recovery-warnings.json` is in `ROOT_FILES_SWEPT` (repo.ts:585), so the remaining library's writable opening sweeps it.
  - Resumed after the old file was rewritten, the split finds no moving warnings and writes nothing.

## FR-743: the restore's entry and the export's notes
- **What the field holds:** `destroyedVerifiedAssetIds` holds the copy's asset ids only (restore.ts:836): no path, no name, no hash.
- **Encrypted projects:** it is written in the clear, exactly as `destroyedUnverifiedAssetIds` is (the encrypted window test checks that no file name is in the entry).
- **Old versions reading new logs:** an older build that reads this log ignores the field (details are free-form). Not run on an older build.
- **Attempts to make the notes say "verified" or "own rule" without proof:**
  - **The own-rule branch:** it needs every restore entry in the log to carry the list. Any older entry, whether count-only or of the FR-410 form, sets `everyRestoreNamed = false`, which gives the hedged sentence.
  - **Who can mark a file destroyed:** only `destroy.ts:119` (`destroyedAt = tx.at`, recorded in the log) and a restore (now always named, carried across restores through the backup's own log). So a moment-matched file that no restore names was destroyed under the source project's own rule.
  - Removing the guard makes the FR-724 and FR-743 tests fail (mutation M5 below).
  - **The window:** a named entry no longer opens it (project-export.ts:252). The old entry form keeps `TWO_VERIFIED` (guard test).
  - I found no case that says "verified" or "own rule" without the record.

## Existing tests changed

| Test | Old | New | Required by the item? | Loosened? |
|---|---|---|---|---|
| restore-governed: "a file destroyed before the backup was made …" (FR-724) | `[SAME_CONTENT]` | `[OWN_RULE]`, title reworded | Yes (FR-743's own-rule clause) | No; still exact |
| restore-governed: "S-M1 (R484 j), probe P1 …" | `[SAME_CONTENT]` | `[OWN_RULE]`, title reworded | Yes | No |
| restore-governed: "FR-724: a file of the backup with the same bytes …" | `[TWO_SAME_CONTENT]` | `[OWN_RULE, RESTORED_VERIFIED]`, plus the old form gives `TWO_SAME_CONTENT` again | Yes | No; strengthened |
| restore-governed: "S-M2 (R484 k)" | rewrite deletes the unverified list | also deletes `destroyedVerifiedAssetIds` | Yes (to simulate the older form faithfully) | No; same expectations |
| restore-governed: "FR-732 (3)" (line ~1702) | same | same | Yes | No |
| restore-governed: "M1" (line ~1719) | same | same | Yes | No |
| retention-old-copies: P5 (R409 c) | backup left behind; warning after delete; `amendments` length 0 | the backup moved; the old one changed by hand so delete keeps it; "no amendment has `oldCopies`" | Yes (it asserted the defect) | **Partly**: the amendments assertion is weaker than claimed (M2) |

The report says both "no new sentence" and that existing sentences are "chosen in more cases". Both are true: no sentence text is new or changed. A researcher now reads different existing sentences in three situations.

## Sentences a researcher now reads differently (export notes of a restored copy), word for word
1. **A file the source project destroyed before its backup, in a copy restored by this version:**
   - Old: "1 file is not included. A verified record in this library shows that it, or another file with the same content, was destroyed under a retention rule."
   - New: "1 file was destroyed under the project's retention rule and is not included."
2. **The same, plus a file left out at the restore for having that file's bytes:**
   - Old: "2 files are not included. Verified records in this library show that they, or other files with the same content, were destroyed under a retention rule."
   - New, as two notes:
     - "1 file was destroyed under the project's retention rule and is not included."
     - "1 file is not included. It was left out when this project was restored from a backup, because a verified record in this library shows it was destroyed."
3. **FR-743's window** (a count-only older restore's false-dated unverified file, then a named restore's verified one):
   - Old: "2 files are not included. They were left out when this project was restored from a backup, because verified records in this library show they were destroyed."
   - New, as two notes:
     - "1 file is not included. It was left out when this project was restored from a backup, because records the app could not verify name it as destroyed."
     - "1 file is not included. It was left out when this project was restored from a backup, because a verified record in this library shows it was destroyed."

The Move screen: "All N files were copied and verified." N now also counts the moved backups and the 1 to 3 files written at the new place (the manifest, the state, the warnings).

## Mutations (each restored with `git checkout -- <file>`)
| # | Break | Result |
|---|---|---|
| M1 | `deleteOldCopy`: `movedBackup` always false | FR-682: 2 tests fail (delete removes moved backups; changed backup kept) |
| M2 | `backupsSplit`: move every backup with any owner (drop `!moved.has(owner)`) | FR-682: 3 tests fail (incl. governance) |
| M3 | `runSwitch`: skip the old warnings rewrite | FR-729: 2 tests fail |
| M4 | `destroyedBasis`: named entries open the window again (drop `!verifiedNamed`) | FR-743 window and encrypted-window tests fail |
| M5 | `destroyedBasis`: own rule even when an older entry is present | FR-724 same-bytes and FR-743 own-rule tests fail |
| — | I1's fix applied locally | the torn-manifest probe then passes (kept only for the probe; file restored) |

## Runs (single files, `nice -n 10`)
- `@ao/library` typecheck: clean.
- move.test.ts: 163 passed.
- restore-governed.test.ts: 77 passed.
- retention-old-copies.test.ts: 40 passed.
- project-export.test.ts: 20 passed.
- backup-governed.test.ts: 23 passed.
- backup.test.ts: 23 passed.
- kept-warnings.test.ts: 13 passed.
- `@ao/library-service` move-finish.test.ts: 48 passed.

Probes were removed. `git status --short` is empty.

## Not checked
- An older released build reading a log that holds `destroyedVerifiedAssetIds` (no older build available; checked by reading only).
- The service's `server.test.ts` (166 tests) and `transcription-jobs.test.ts` were not re-run.
- A real Mac: a cloud-synced or removable destination, and Finder files in `Backups`.
- What the service answers for I1's SyntaxError in words (`toApiError`): not traced to the screen.

---

# Second look (fix round ccb8329..ff1f655, Ruling R772)

## Verdict: READY

There is one Minor, which can be listed. In no case I built was a backup lost or wrongly deleted.

## 1. I1: torn and wrong-shaped Backups files (probe, real runs under a temp root)

Setup: a split of A out of {A, B}, with two backups each. For every case I then checked three things:
- the split succeeds;
- no B backup ever reaches the new place;
- every A backup is either at the new place, byte-equal and verified, or still at the old place.

| Old place's files | A's backups moved | "Delete the old copy" leaves at the old place | Sentence |
|---|---|---|---|
| manifest `{ torn`, `""`, `[]`, `null` or `"x"` (state readable) | 2/2 (through `owners`) | B's 2 | none |
| state `""`, `[]`, `null` or `"x"` (manifest readable) | 2/2 (through the manifest) | B's 2 | none |
| both `{ torn`, both `""`, or both `[]` | 0/2 | all 4 | "4 backups in the old library's Backups folder could not be matched to a project and were left where they are." |

- **With both files unreadable, nothing is attributed to any project.** Nothing moves and nothing is deleted. Wrong attribution is impossible, because `backupOwnersAt` (move.ts:564) has no rule other than the manifest's `projectId` and the state's `owners`.
- In the torn-manifest cases the new place writes no manifest; the new library rebuilds its own and lists both of A's backups.

## 2. M1 (a): the remaining library forgets the moved backups

**The usual case.** The move route ends with `state.adopt(lib)` on the new place (`apps/library-service/src/routes/libraries.ts:444`). So the remaining library is open in the service only if the researcher opened it before confirming the delete. Confirmed by reading.

**What runs when it is open** (`forgetMovedAwayBackups`, `export/backup.ts:1606`):
- It is called only for a split, when `remainingRepo` is the library at the old root and has a different id from the moved library (move.ts:1802).
- The manifest is changed through the existing `forgetMissingBackups`, so only files that are really absent are forgotten. The names it gets are only those `deleteOldCopy` unlinked as verified moved backups (move.ts:1755).
- From the state, it drops keys only of moved project ids that the library does not hold. `owners` are kept.
- The test checks that B's manifest entries and B's five kinds of state key are unchanged.

**Mutation.** I made `isGone` true for every key, so B's keys were dropped too. The M1 (a) test failed.

**Stale entries in the usual case.** The read paths are unchanged since the first look:
- `listBackups` lists only files that exist;
- prune and the destruction lists work per project;
- `restoreBackup` looks up the manifest only for a file present at that path;
- a later backup of the same name replaces the entry (`list`/`forget`).

The probe in the first look (a backup and a prune of the staying project after the delete) still covers this. They are still harmless.

## 3. M4: the sentence for backups that cannot be matched
- **The sentence, word for word.** These are the only two forms, and they come only when the count is above zero (move.ts:1782-1792):
  - "1 backup in the old library's Backups folder could not be matched to a project and was left where it is."
  - "N backups in the old library's Backups folder could not be matched to a project and were left where they are."
- **Never deleted.** The count happens after the deletions and touches nothing. Deletion is still limited to the move's verified hashes.
- **Where a person sees it.** It is shown on the Move screen after "The old copy was deleted.", as fixed service text in a `<p role="status">{deletedNote}</p>` (MoveLibrary.tsx:253 and :430). It holds no user text and no path, so `UserText` is not needed. It is also written into the `library.old-copy-deleted` audit entry.

## 4. M2 and M3
- P5 now asserts exactly one amendment, whose `backups.removed` = `Backups/<moved backup>`, with no `oldCopies`.
- P5b fails when `movedBackup` is broken (mutation below).

## 5. Nothing else changed
- The fix round removed no line from any existing test except P5's weak assertion, which is now exact.
- The `backupOwnersAt` refactor keeps `backupsSplit`'s behaviour: all of move.test.ts passes, and so do the probes above.

## Finding

### Minor
**S1. When the split could not tell the moved project's backups, they can stay behind with no word at all.**
- Where: move.ts:1782-1792.
- What the count covers: M4 counts backups that have no owner *at the time of the delete*. If the remaining library rebuilds its manifest between the move and the delete, it does so from each backup's own `backup.json`; any opening that calls `listBackups` does this. The moved project's backups are then "matched" (to the moved project), so they are not counted.
- How I know (probe):
  - both files torn, then a split;
  - the remaining library opened and `listBackups(B)` called, which rebuilt the manifest;
  - then "Delete the old copy".
  - Result: A's 2 backups were still at the old place and none at the new place, and `warnings` was `[]`. They are not lost, but nobody is told, and the moved project shows no backups at its new place.
- Smallest fix: in the same count, also count backup-named files whose owner is in `rec.movedProjectIds` and whose `Backups/<name>` is not in `hashes.files`.
  - That needs its own sentence, because they were matched. Proposed: "1 backup of a moved project could not be moved with it and was left in the old library's Backups folder." / "N backups of moved projects could not be moved with them and were left in the old library's Backups folder."
  - This is a wording decision, so list it for a ruling.

## Mutations (each restored with `git checkout -- <file>`)
| Break | Result |
|---|---|
| I1: `readJsonMaybe` back to `.then(ok, fail)` | both R772 I1 tests fail |
| M4: count matched backups too | all 3 R772 M4 tests fail |
| M1: `isGone` true for every key (staying project's notes dropped) | R772 M1 (a) fails |
| P5b: `movedBackup` always false | P5b fails |

## Runs (single files, `nice -n 10`)
- move.test.ts: 170 passed.
- retention-old-copies.test.ts: 41 passed.
- restore-governed.test.ts: 77 passed.
- `@ao/library-service` move-finish.test.ts: 49 passed.
- `@ao/library` and `@ao/library-service` typecheck: clean.

Probes were removed by exact name. `git status --short` is empty.

## Not checked
- A real Mac.
- The full service `server.test.ts`: not re-run by me.
- The screen showing the sentence: read only; no UI test was run.
