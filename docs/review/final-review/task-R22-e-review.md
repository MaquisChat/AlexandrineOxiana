# Round 22, batch E — review (r22-e-engine, e793996..ccbadc1)

## Verdict: READY WITH FIXES

One Important finding. No Critical ones. Item 2 is sound. Item 1 does what was asked at the OPENING. It goes wrong when the record is damaged while the library is open.

## Important

**I1. A record damaged while the library is open is now hidden by "Check library" and dropped from the index without a word.** `packages/library/src/reconnect.ts:422-424`, `packages/library/src/index/rebuild.ts:239-240`.
- What happens: the check and the rebuild skip every `damaged` entry. They assume the opening has already said it. But the opening only says what it found when it ran. Suppose a loaded, healthy project's `project.json` is torn while the library is open (a sync tool, an edit by hand, a disk fault):
  - "Check library" answers `errors: []`, and `integrityWarnings` is empty.
  - "Rebuild library from folder" answers `indexed: 0, errors: []` and removes that project's rows from the index. The repo still lists the project and accepts changes to it, but search no longer finds it.
  - At the base, both reported an error row (`Projects/<name>/project.json: …`), read from the base code (`git show e793996:…/reconnect.ts` ~421, `rebuild.ts` ~239).
- Proved by probe P10: open a library, tear a loaded project's `project.json`, then run `checkIntegrity(full)` → `errors [] warnings []`, and `rebuildIndex` → `{"indexed":0,"errors":[]}` with no project rows left.
- Smallest fix: skip only the folders the opening said. Pass the set of `project-record-damaged` files (from `repo.integrityWarnings`) into the check and the rebuild, and keep the old error row for any other damaged entry. Alternatively, have `checkIntegrity` return its own `project-record-damaged` finding, which the service merges into its answer. Add a test: damaged after the opening → the check says it.

## Minor
1. **Untested branch: `completeRecordedResolves` with `leave`.** `pending-writes.ts:550` is load-bearing: a choice recorded for a marker in a damaged folder would otherwise roll back or close there, because it acts on the folder directly, before any project is loaded. I removed the line and all 10 tests of `damaged-project.test.ts` still pass. Add a test with a recorded resolve.
2. **Untested call: `writeState`'s `makeBackupsDir`.** In `backup.ts:601` I put back `mkdir(dir,{recursive:true})` and `backup-root-gone.test.ts` still passes 3/3. With the root gone, `backupRun` fails before the `try`, so `recordFailure → writeState` is never reached. The report's "recordFailure → writeState would have done the same" is not proved by any test. A test could remove the root after `makeBackupsDir` (`backupSeams.stateWrite` or `failBackup`).
3. **`pending-writes.ts:305` `appendResolve` changed behaviour.** `loadProjectFolder` now returns null for a damaged record where it used to throw. A resolve of a loaded project whose record was damaged during the session now carries on: it appends `txn.resolve` into that folder, using the in-memory state. Before, it was refused. Fix: pass `onDamaged` and throw.
4. **A `project.json` that is a folder still stops the whole library from opening.** This was probe P7: the opening refuses with `EISDIR: illegal operation on a directory`. `readProjectRecord` only treats ENOENT/ENOTDIR as absence, and any other read error is thrown. The same holds for EACCES, which I could not probe as root. This was not one of the five listed shapes, but it is the same fault to the researcher. Fix: treat EISDIR as `damaged`.
5. **The Resolve list still offers a choice the app cannot carry out.** `GET /libraries/pending-writes` lists the damaged project's marker as "a project" with `canRollBack: true` when the record has the wrong shape (probe P1: one pending write at the first opening). Choosing it is refused with NotFound. The implementer deferred this.
   - The read-only opening's `incomplete-write-pending` ("N interrupted change(s) will be finished or rolled back when the library is opened read-write") counts that marker too. It will not be finished.
6. **Repair while OPEN.** After `project.json` is put back good, the project stays absent until the library is reopened, and a change to it gets NotFound (probe P3). A rebuild meanwhile indexes it (`indexed: 1`, project row present), so search shows a project the list does not. The fixed sentence does not say "then open the library again". This needs a ruling on the sentence, or the project could be loaded on the next rebuild or check.
7. **Three rules for "a project folder without a usable record".** The rules differ:
   - `readProjectRecord` counts `governance.yaml`, `Sources` or `audit` as marks of a project.
   - `move.ts:513` counts `governance.yaml`, `Sources` or a `project.json` that exists. It does not count `audit`.
   - `restore-record.ts:207` counts a non-empty `audit` or a non-empty `retention`.

   So a folder that holds only `retention/` is evidence to a restore but is said nowhere at the opening. A folder that holds only `audit/` is said at the opening but is copied by the move as plain files. The brief asked to build on one rule.
8. **The CLI's warning does not name the folder.** `apps/cli/src/commands/common.ts`: with two damaged projects, the two lines are identical except for the kind of damage. The implementer deferred this.
9. **A record of a newer format is called damaged.** `formatVersion !== 1` counts as "not a project record", so a record written by a newer app would be called damaged, and the sentence says "put back a good copy". The risk is low, because a newer `library.json` makes the library read-only first.

## Walkers of `Projects/` and the damaged folder
| Walker | What it does with the damaged folder | How known |
|---|---|---|
| Opening: `loadProjects` / `loadProjectFolder` (state.ts) | Not loaded; one warning per folder | test; P2 (2 folders + `.DS_Store` + loose file → exactly 2 warnings, own `file` each) |
| Opening: `recoverTransactions` / `completeRecordedResolves` (`leave`) | Marker left; not rolled back. Invalid markers are still reported (as before) | test + mutation (txn.ts skip removed → test fails); pending-writes skip untested (Minor 1) |
| Opening: `sweep` | Only `.creating-*`, `.tmp`, root files; trash kept while the marker is left | reading |
| Opening: incomplete lines, anchors, outbox | Loaded projects only; `someFolderUnidentified` keeps the outbox waiting; the anchor of its id is kept (no pruning) | reading |
| Repair while closed | Next opening loads it, warning gone, the left marker is rolled back (`rolled-back-incomplete-write`, `half-made.txt` removed) | P1 |
| Index rebuild / freshness (`listProjectEntries`, `computeStamps`, `isIndexStale`) | Skipped. An index from before the damage is stale at the opening, and the rebuild drops its rows | test; P4. But see I1 |
| Incremental sink (`sink.ts`) | Looks up by id; damaged entries have no data → never matched | reading |
| Job journal (`job-journal.ts:687`) | Unidentified folder → rows of unknown projects wait (now also for "missing with marks", which before dropped them) | reading |
| "Check library" (`reconnect.ts expectedFiles`) | Skipped; the service's answer carries the opening's warning | test; I1 |
| Backups: by hand, daily, prune | Per loaded project; never reached; its backups are kept | test (hashes) |
| Restore of its backup | New id, new folder `Damaged (restored …)`; backups of bad id not listed as the restored one's; damaged folder unchanged | test; P5 |
| `restore-record unloadedFolders` | Reads its audit/retention as evidence, read-only | reading |
| New project of the same name | Gets another folder (folded names) | test |
| Move (`planMove`/`executeMove` → `readProjects`) | Refused before anything is copied ("…repair or remove them first: Projects/Damaged"); destination not created | test; P6 (planMove; executeMove runs planMove first, read) |
| Retention `lookAtPlace` (old places), `attention.projectFolders` | Parse failure → not a project; read-only | reading |
| Watched folders, recovery code, project exports, consent hooks | Per loaded project; never reached | reading |

## Other questions pressed
- **`projectId: "*"`.**
  - The service maps it to `project: "library"` with `place` set to the folder.
  - The UI (`bannersFor`) does not group it per project, so two damaged projects give two banners (P2).
  - It has no `keptId`, so no dismiss button.
  - It is pushed after `keepRecoveryWarnings`, so it is never persisted to `recovery-warnings.json`.
  - `noteAttempt`, `auditFaultsAt` and the fingerprint ignore it.
- **Folder name as outside text.**
  - Names with a newline, a U+202E bidi override and 200 characters are each said once, with `file` exact and a detail without the name (P8).
  - `errorLogFields` drops messages, so the move refusal's name is not logged.
  - `log-fields.test.ts` 13/13; the service test asserts no log line holds the name.
  - The UI test asserts the `dir=auto` isolation.
- **Encrypted.** Key files are inside the hashed folder (test); nothing loads it, so nothing unlocks it; the index rows go at the rebuild that the stale check forces (P4 shape).
- **`makeBackupsDir`** (P9):
  - `Backups` as a FILE: fails with ENOTDIR at the state write (before: EEXIST at the mkdir). Nothing is written elsewhere.
  - Dangling symlink: fails with ENOENT; the target is not created (before: ENOENT).
  - Symlink to a folder elsewhere: the backup is written there, exactly as before (recursive `mkdir` also succeeded). The `PathEscapeError` guard does not cover a symlinked `Backups`. This predates the batch and is not a regression.
  - The EEXIST path and a first backup into a library without `Backups`: test 3. The existing backup, restore and move files are in the report's runs; I did not re-run them.

## Mutations
- `txn.ts` `if (leave?.(i)) continue;` removed → `damaged-project.test.ts` "interrupted change … not rolled back" fails (1/10). Restored.
- `pending-writes.ts` `if (leave?.(i)) continue;` removed → 10/10 still pass (Minor 1). Restored.
- `makeBackupsDir` made recursive → `backup-root-gone.test.ts` 2/3 fail (old place exists; PathEscapeError instead of ENOENT). Restored.
- `writeState` alone made recursive → 3/3 pass (Minor 2). Restored.
- The two "passed before the fix" tests are honest guards:
  - The no-marks guard would fail if `PROJECT_MARKS` were widened.
  - The "Backups created" guard would fail if `makeBackupsDir` did nothing, because the state write would get ENOENT.

Probe file removed; `git status --short` is empty.

## Runs (single files, nice 10)
- library: `damaged-project` 10/10; `backup-root-gone` 3/3; `lock-mid-read` **44/44 (1305 s)**; probe P1–P10 (removed).
- library-service: `damaged-project` 1/1; `log-fields` 13/13.

## Could not check
- EACCES on `project.json` (the tests run as root).
- A real Mac rename of the library folder: the APFS and Finder behaviour of item 2.
- The UI's "Check library" screen (MissingFiles) ignores `integrityWarnings`; it always did, and the brief keeps the interface out of scope.
- I did not re-run the existing backup, restore, move, rebuild and check suites; I rely on the report's runs.
