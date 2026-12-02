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

## Second look (fix round, ccbadc1..c390032)

### Verdict: READY WITH FIXES

There is one Important finding, a case that point 8 missed. Every other point is mended, and each mend is held by a test that fails when its line is removed.

### Important
**S1. The old copy left by "Delete the old copy" of a whole move calls its project damaged.** This breaks the point-8 rule that no folder the app makes on purpose is ever called damaged.
- Where: `packages/library/src/repo/state.ts` `readProjectRecord` (`PROJECT_MARKS`).
- What happens:
  - A whole (not split) move is made.
  - A note is dropped in the old copy's `Projects/Field/Sources` afterwards. That note was not part of the move.
  - "Delete the old copy" then deletes the verified files, including `project.json`. It keeps the note, and keeps the top `MOVED.json` "until you remove them".
  - Opened, the old copy is `read-only` / `moved`, and it says `project-record-damaged` for `Projects/Field`. That folder holds only `Sources/my-note.txt`.
  - So the researcher reads "…damaged… To get the project back, restore it from a backup, or put back a good copy of the file…", about a project that has simply moved.
  - A deletion cut short would leave the same kind of folder. The fix round's point-8 test covers only a SPLIT move, where `Projects/<n>/MOVED.json` keeps the folder skipped.
- How I know: probe P12, using `executeMove` (whole), `deleteOldCopy` and opening the old root. The result was `leftovers: ["Projects/Field/Sources/my-note.txt"]`, mode `read-only moved`, and warnings `[["project-record-damaged","Projects/Field"]]`.
- Smallest fix: in a library that is an old copy marked by its top `MOVED.json` (`readOnlyReason` "moved"), a folder with no `project.json` is not a project, as it was before FR-803. The five shapes of a readable-but-bad record stay detected. Add the whole-move case to the R798 8 test.

### Minor
1. **Open point (a): a record DELETED while the library is open.**
   - What the person sees: "Check library" shows one row, `Projects/<name>/project.json — project.json: missing`. "Rebuild" shows the same row and keeps the project's rows, so search still finds it (P13).
   - At the base there was no row, and the rebuild dropped the rows silently.
   - The row is true: the project will be left out at the next opening. Keep it; nothing to mend.
2. **Open point (b): an unlocked ENCRYPTED project whose record is damaged while the library is open.**
   - What the person sees: after a rebuild, search no longer finds that project's contents (only its outline rows remain) until the library is opened again. The check and the rebuild do show the error row for its `project.json`, so there is a pointer.
   - Narrow. Not needed now. If it is mended, `reloadUnlocked` could fall back to `opened.held(rel)` as `populate` does.
3. **EACCES is held only by `it.skipIf(asRoot)` tests.**
   - `pnpm test:nonroot`'s `rootSkippedFiles` finds both new files (`packages/library/src/repo/damaged-project.test.ts`, `apps/library-service/src/damaged-project.test.ts`).
   - I ran the library file as `nobody` through `setpriv`: 17/17.
   - EPERM, EIO and the other listed codes are not tested (there is no seam). That EMFILE and the other process-local codes still stop the opening is seen by reading only (`state.ts` rethrows any code not in `RECORD_CANNOT_BE_OPENED`).
   - The EACCES test hashes the folder through the opening, the rebuild, the check and a new project, but not a backup. For EISDIR, probe P11 hashed it through the opening, the rebuild, the check, a backup by hand, `backupIfDue` and a new project: identical. The pending writes are empty.
4. **The command line names the folder but does not give the fixed sentence.**
   - With `visible`, a newline, ESC or U+202E becomes an escape, and each warning stays on one line (test R798 7).
   - The line carries the engine's detail, not the fixed sentence with how to get the project back. The fix brief asked only that the folder be named.

### Point by point
1. **I1.**
   - P10 again, damaged after the opening:
     - check: `[{path:"Projects/Loaded/project.json", message:"project.json: Expected property name…"}]`. This is the base's row shape and message (`reconnect.ts` at e793996: `${rel}/project.json`, parser message prefixed `project.json: `).
     - rebuild: `errors:[{folder:"Projects/Loaded", message:"project.json: …"}]`, also the base row. In addition `indexed: 1`, the project is still listed, and search finds it (the base dropped it).
   - Repaired while open: the rebuild and the check leave the project out until the library is opened again (fix-round test).
   - Mutations that fail tests:
     - the `leftOut` skip removed from `reconnect.ts:427`: the 6 shape tests fail;
     - the same skip removed from `rebuild.ts:244`: the 6 shape tests fail;
     - `held` removed at `rebuild.ts:248`: the after-opening test fails.
2. **The new kind.** See Minor 3 and P11.
3. **The sentences.** Both match the fix brief word for word (checked mechanically against `StatusBanner.tsx`). Each lives once, in `StatusBanner.tsx`; the only other file holding it is `StatusBanner.test.tsx`. The service carries `kind` and `place` for both kinds. On the command line, see Minor 4.
4. **The Minors from the first review.** Each line removed makes its test fail:
   - Minor 1: `pending-writes.ts:571` `leave` → R798 6 fails.
   - Minor 2: `backup.ts:601` made recursive → R798 6 in `backup-root-gone` fails.
   - Minor 3: the `onDamaged` throw at `pending-writes.ts:320` made a no-op → `pending-writes.test.ts` R798 4 fails.
   - Minor 5: `leftWithItsFolder` at `pending-writes.ts:184` removed → R798 5 fails; the read-only subtraction at `repo.ts:726` removed → R798 5 fails.
5. **Point 8.**
   - Stood up through the engine's own calls: retention destruction (`destroyRaw`), the split move, and the deletion of its old copy.
   - Laid out by hand: the interrupted creation. It is a hidden `.creating-*` folder, so it is trivially skipped.
   - The claim that there is no "delete a project" operation is true by grep.
   - Missed: the whole move's old copy (S1). I also checked a restore's failed go-live: it never removes a live folder (`restore.ts:898`), so nothing is left there.
6. See Minors 1 and 2.
7. **Nothing broken.**
   - library: `damaged-project` 16 passed, 1 skipped as root; `pending-writes` 23/23; `backup-root-gone` 4/4; `reconnect` 61/61; `index/index` 60/60; `repo/repo` 63/63; `export/backup` 23/23; `pending-writes-close` 14/14; `txn-completion` 9/9; `move` 170/170; `rebuild-interrupted` 13/13.
   - library-service: `damaged-project` 1 passed, 1 skipped as root; `log-fields` 13/13.
   - ui: `StatusBanner` 84/84.
   - cli: the R798 7 test 1/1.

Probes and mutations are removed and every file is restored; `git status --short` is empty. My temporary folder for the `nobody` run (`/tmp/ao-r22e-review-nr-sdwB`) is removed.

### Could not check
- `lock-mid-read.test.ts` at the new head. It passed 44/44 at ccbadc1. At about 1,300 s it exceeds the 600 s limit of a foreground command, and background runs were ruled out after the restart.
- The whole `cli.test.ts`: only the R798 7 test was run.
- EPERM, EIO and EMFILE by test.
- A real Mac.
