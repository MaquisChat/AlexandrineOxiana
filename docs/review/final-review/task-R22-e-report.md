# Round 22, batch E — report (the engine: FR-803, and the backup check that re-created a gone library folder)

Worktree `.claude/worktrees/kg-3b`, branch `r22-e-engine`, base e793996. Two commits, not pushed:
- `aa98e29` fix(library): a backup path never re-creates a library folder that is gone (item 2)
- `ccbadc1` fix(library): a library with one damaged project.json opens (FR-803) (item 1)

## Item 1 — FR-803: a damaged `project.json` no longer stops the library from opening

### What I found
- At the base the loader (`repo/state.ts` `loadProjectFolder`) did `parseProjectJson(JSON.parse(...))` with no catch: a torn, non-JSON, wrongly shaped or empty record threw out of `openRepo`, so the library did not open. A folder whose `project.json` was missing was skipped silently.
- The R778 shared rule is `readEntryRecord` (`repo/io.ts`): an entry of `Projects/` that is not a folder is not a project. `index/changes.ts` `listProjectEntries` (used by the rebuild, "Check library", the index sink and the job journal) already turned a parse failure into an `error` entry, which the rebuild and the check reported as an error row with the parser's message.
- Recovery at the opening: a marker whose project folder has an unreadable `project.json` is already `invalid` (`txn.ts` `unsafeOnDisk`), so nothing is done with it. But a record of the wrong shape that keeps its `project.id` still matched, and the opening would have rolled the change back inside the damaged folder (proved: with my skip taken out, the marker test fails because `half-made.txt` is removed).

### What I built
- `repo/state.ts`:
  - `readProjectRecord(root, name)` is now the one rule, for the opening, the index rebuild and "Check library". It answers `none` / `project` / `damaged` (`torn or not JSON`, `not a project record`, `empty`, `missing`).
  - "Missing" counts only when the folder keeps another mark of a project: `governance.yaml`, `Sources` or `audit` (`PROJECT_MARKS`). That is move.ts's rule and a restore's evidence rule put together. A folder with none of these marks is still silently not a project.
  - Other read errors (a refused permission, an I/O error) still throw, as before.
  - `damagedProjectFolders(root)` finds the damaged folders before the opening does anything.
  - `loadProjectFolder` takes an `onDamaged` callback. `loadProjects` pushes one warning per folder: `{ projectId: "*", kind: "project-record-damaged", file: "Projects/<name>", detail }`. The detail is `a project folder's record file (project.json) is damaged (<how>); that project was not opened and nothing in its folder was changed`. It never contains the folder's name.
- `repo/audit-store.ts`: new kind `project-record-damaged`, and the doc of `file` widened to cover it.
- `repo/repo.ts` `openRepoInternal`: when the library is opened writable, markers whose `projectFolder` is a damaged folder are left alone. This uses a `leave` predicate passed to `recoverTransactions` (`txn.ts`) and to `completeRecordedResolves` (`pending-writes.ts`): no roll-back, no completion and no report for them. A manual "Resolve…" of such a marker is already refused by `resolvePendingWrite`/`closePendingWrite` (`core.projects.get` → NotFound), so nothing writes there.
- `index/changes.ts` `listProjectEntries` uses `readProjectRecord`. A damaged project is an entry with `damaged: true` (and an `error`). The job journal still sees it as an unidentified folder, so job rows of an unknown project wait, as before.
- `index/rebuild.ts` `populate` and `reconnect.ts` `expectedFiles` skip `damaged` entries, so there is no error row. The rebuild and the check treat the folder as if it were not there; the check's answer carries the warning through `integrityWarnings`.
- `apps/library-service/src/state.ts` `integrityWarnings()` (not the folder-watch code): for this kind, `place` is the folder's name, taken from `file`. That folder name is never logged.
- `packages/ui/src/components/StatusBanner.tsx`: a `PLACE_WARNINGS` entry, so the folder name is shown through `UserText`. Without it the existing list would have shown the generic "Something in library needs attention".

### What happens elsewhere (found by reading, then tested)
- **Opening:** nothing in the folder is written, including the sweep. `sweep` only touches `Projects/.creating-*`, `.tmp` and root files. Incomplete-line trimming, anchors and outbox moves happen only for loaded projects. `settleOrphanOutbox` already waits while any folder is unidentified (`someFolderUnidentified`).
- **Index rebuild / Check library:** they only read, and now skip the folder.
- **Backup:** backups are per project, by id. The damaged project is not in `listProjects`, so the daily check (`runScheduledBackups` → `backupIfDue`) never reaches it. Backups and prunes of other projects touch only `Backups/`. Its existing backups stay in `Backups/`: prune works by project id and is never run for it.
- **New project:** `createProject` picks the folder name against `namesIn(Projects/)`, so a project named "Damaged" gets another folder.
- **Restore — it can bring the project back:** `restoreBackup` always restores under a new project id into a new folder (`restore.ts` ~709, collision-suffixed). With the damaged folder in place, a backup of that project restores beside it, as a project of its own, with its sources. The damaged folder is unchanged. `restore-record.ts` `unloadedFolders` reads that folder's audit/retention files as evidence, read-only. **However**, the damaged folder stays, and so does the warning at every opening, until the researcher moves the folder away by hand. Nothing in the app removes it.
- **Move library:** it does not travel. `move.ts` `readProjects` (~line 487) refuses the whole move before anything is copied, with `MoveNotAllowedError("unreadable-project", "These project folders have no readable project.json, so their governance cannot be checked; repair or remove them first: Projects/<name>")`. That is the existing, deliberate rule (move.test.ts I4): a folder's governance must be checked before its data goes to the new place. The folder is unchanged (tested). Not changed: see NEEDS A RULING.
- **`library.json` damaged:** unchanged. The loader of `library.json` was not touched.

### Tests (each seen failing first unless said)
- `packages/library/src/repo/damaged-project.test.ts` (10). Before the fix, 9 failed with the parser's error; the "missing" case failed with no warning. The "no marks" guard passed before and after.
  - The five shapes (`it.each`): the library opens read-write, only the other project is listed, the warning is said once with its `file`, and the detail does not name the folder. A governed change in the other project works. The rebuild shows `indexed: 2, errors: []` and the check `errors: []`. Every file and folder of the damaged folder hashes the same.
  - An encrypted damaged project: the same checks.
  - A folder with no record and no marks: no warning (guard).
  - An interrupted change in the damaged project (crash `before-audit`, record of the wrong shape with its id kept) is not rolled back. Its folder hashes the same, and the other project takes a change. Mutation check: with the `leave` skip removed, this test fails.
  - A backup by hand and by `backupIfDue`, a new project of the same name, and a restore of the damaged project's backup all leave the folder identical. The restore gives a new folder and the restored source.
  - Move: refused with `unreadable-project`, folder identical.
  - A second mutation check: with the rebuild/check skip removed, the five-shape tests fail at the rebuild.
- `apps/library-service/src/damaged-project.test.ts` (1). It failed without the service mapping (no `place`). It checks that the library opens through the service, `/projects` lists only the good project, and `libraryState()` and `GET /libraries/integrity` carry `{ projectId: "*", kind: "project-record-damaged", place: "Ledger Ward 7" }`. It also checks that the detail does not contain the name, `report.errors` is `[]`, and no log line contains the name.
- `packages/ui/src/components/StatusBanner.test.tsx`: new test "FR-803 (R796)…". It failed without the UI entry. It checks the exact sentence and that the folder name is isolated (`dir=auto`).

### Researcher-visible sentence (new), word for word
"A project's folder in this library could not be read, because its record file (project.json) is damaged: {the folder's name}. The other projects are not affected. Nothing in that folder has been changed. Restore the project from a backup, or put back a good copy of the file."

## Item 2 — the backup check re-created a gone library folder

### What I found
There were three `fsp.mkdir(dir, { recursive: true })` calls in `packages/library/src/export/backup.ts`:
- `writeManifest`
- `writeState`
- `backupRun`

`backupIfDue` (the service's daily check, `state.ts` `runScheduledBackups`) reaches `backupRun`. That call re-created `<old root>/Backups`, and `recordFailure` → `writeState` would have done the same. Proved: the new test failed at "the background check (backupIfDue)" with the old place existing. Lists, `unresolvedBackupsOf` and `backupFailure` read only. A manifest write happens only when backup files were read, so it cannot run with the root gone.

### What I built
`makeBackupsDir(dir)` in `backup.ts` makes `Backups` itself, never its parents, and ignores EEXIST. It replaces all three calls. With the root gone, the path fails with ENOENT and nothing is created. No other `mkdir` in backup.ts or in what it calls makes `Backups`.

### Tests
`packages/library/src/export/backup-root-gone.test.ts` (3):
- With the root renamed away, each path leaves the old root non-existent: `backupIfDue`, `listBackups`, `backupProject`, `pruneBackups`, `unresolvedBackupsOf`, `backupFailure`. This failed first at `backupIfDue`.
- A backup with the root gone rejects with `code: "ENOENT"`. It failed first: the old code gave a PathEscapeError after re-creating the folder.
- With the root in place and `Backups` removed, a backup creates `Backups` (guard; it passes before and after).

## Existing tests changed
None.

## NEEDS A RULING
1. **Move library with a damaged project.** Today the whole move is refused (`unreadable-project`, "…repair or remove them first: Projects/<name>"), before anything is copied, and the folder is untouched. The brief wanted the folder to "travel with the library as it is". That would bypass the move's governance check for a folder whose rules cannot be read (that is why move.test.ts I4 refuses it). Options:
   - (a) Keep the refusal, and say in the move screen's words that the damaged project must be restored or its record put back first.
   - (b) Copy the folder byte for byte, unchecked, and verify it by hash like any file, with the warning carried to the new place.
   - (c) Leave it behind.

   Recommendation: (a). It is safe and matches the banner sentence. (b) needs a ruling on governance.
2. **Restore and the warning.** Restore works: the project comes back as a new project in a new folder, beside the damaged one. But the damaged folder and its warning remain at every opening until the researcher moves that folder out by hand, and the sentence does not say so. Options:
   - (a) Keep the sentence as fixed.
   - (b) Add: "After restoring, move the damaged folder out of the library's Projects folder to stop this message."

   Recommendation: (b), if the owner agrees. I did not change the fixed sentence.

## Found that the brief did not expect
- A marker into a folder whose record is torn, not JSON, empty or missing was already `invalid` (nothing done). Only "wrong shape with its id intact" was exposed, and the skip now covers every shape.
- Such an invalid marker is still reported as `invalid-txn-marker` against the damaged project's id. The service names that project "a project" because it is not loaded.
- A folder with `governance.yaml`, `Sources` or `audit` but no `project.json` used to open silently. It is now said (the "missing" shape), per the brief.
- `minor (deferred)`: the CLI (`apps/cli/src/commands/common.ts` `integrityViews`) prints kind and detail only. For this warning it does not name the folder (the detail deliberately does not).
- `minor (deferred)`: the Resolve list still lists a marker of the damaged project. Choosing it is refused (project not found), and nothing is written.

## Runs (single files, `nice -n 10`; last summary line)
- library: `backup-root-gone` 3/3; `damaged-project` 10/10; `backup` 23/23; `backup-state-closing` 6/6; `backup-manifest-d15` 13/13; `backup-closing` 5/5; `backup-governed` 23/23; `backup-r138` 20/20; `backup-read-fails` 1/1; `destruction-reading` 4/4; `restore-governed` 77/77; `restore-lock-state` 15/15; `retention-check-unmade` 1/1; `retention-r147` 37/37; `retention-restore` 9/9; `in-library` 34/34; `audit-reasons` 32/32; `recovery-code` 31/31; `restore-sealed-purposes` 12/12; `review-held` 67/67; `retention-closing` 10/10; `retention-old-copies` 41/41; `retention` 23/23; `repo` 63/63; `attention` 34/34; `move` 170/170; `stray-files` 1/1; `automation` 1/1; `closed-library` 6/6; `import-settings` 7/7; `reconnect` 61/61; `index` 60/60; `job-journal` 28/28; `library` 35/35; `rollback-rerun` 30/30; `rebuild-interrupted` 13/13; `lock-pending` 3/3; `pending-writes-close` 14/14; `pending-writes` 22/22; `txn-completion` 9/9; `txn-temp-sweep-unit` 2/2; `txn-temp-sweep` 11/11; `close-guard` 942/942; `watch` 144/144.
- library-service: `damaged-project` 1/1; `log-fields` 13/13; `integrity-progress` 4/4; `server` 169 passed, 1 skipped (the skip is already in the file).
- ui: `StatusBanner` 83/83; `Library` 53/53.
- Typecheck: `@ao/library`, `@ao/library-service`, `@ao/ui` clean.
- Not run: `repo/lock-mid-read.test.ts`, which imports backup.ts. It takes about 2,000 s under load (R778), so I left it for the coordinator's full run.

## Fix round

Implementer of the fix round (a fresh one), worktree `.claude/worktrees/kg-3b`, branch `r22-e-engine`, from ccbadc1. Eight commits, one per ruling, not pushed:
- `6c47cae` point 1
- `91d0922` point 2
- `b411fca` point 3
- `49ab19a` point 4
- `9567fa7` point 5
- `d726f9b` point 6
- `38671fd` point 7
- `c390032` point 8 (head)

### 1. The check and the rebuild skip only the folders the opening said (I1, Minor 6)
- How they know: the opening of a repository is recorded against its library handle (`noteOpening`, `packages/library/src/repo/state.ts:187`, called at the end of `openRepoInternal`, `repo/repo.ts:853`). `projectsAsOpened(lib)` (`state.ts:192`) answers two questions:
  - `leftOut(rel)`: whether the folder is named by one of the opening's `project-record-damaged` or `project-record-unreadable` warnings (`LEFT_OUT_AT_OPENING`, `state.ts:182`);
  - `held(rel)`: the record, as loaded, of the project the repository holds at that folder.

  This follows `backup.ts`'s `backupsInFlight` (a WeakMap on the Library). So every caller of the check or the rebuild with that library follows the rule without a change: the service, the CLI's `rebuild-index`, `reconnectLibrary`. A library on which no repository was opened gets the behaviour of the base.
- "Check library" (`reconnect.ts:427`) skips only `leftOut` folders. Any other entry without a record gives the base's row: `{ path: "Projects/<name>/project.json", message }`.
- The rebuild (`index/rebuild.ts:244-249`) skips only `leftOut` folders. Any other entry without a record gives the base's row: `{ folder: "Projects/<name>", message }`. A project the repository still holds is then indexed from its record as loaded, so its rows stay and search still finds it.
- A folder the opening said and that is repaired while open stays left out by both until the library is opened again (Minor 6).
- Messages, row by row against the base (`git show e793996:packages/library/src/index/changes.ts`):
  - the base's messages are kept: `project.json: <the parser's words>`, and for a read error the error's own message (`readProjectRecord` now carries `message`, `state.ts:133`);
  - `ProjectEntry.damaged` (no longer read) was removed.
- Tests (`repo/damaged-project.test.ts`), both seen failing first:
  - "a record damaged AFTER the opening…": it failed at the check, `errors: []`. It now checks the check's row, the rebuild's row, and that search finds the project (by text and by project);
  - "a folder the opening said and that is repaired…": it failed with `indexed: 2`. It now checks that the rebuild and the check leave the project out, and that the next opening lists and indexes it.

### 2. The sentence (`packages/ui/src/components/StatusBanner.tsx:224`, the one place it lives)
"A project's folder in this library could not be read, because its record file (project.json) is damaged: {the folder's name}. The other projects are not affected. Nothing in that folder has been changed. To get the project back, restore it from a backup, or put back a good copy of the file and open the library again. A restored project comes back in a new folder; this message stays until the damaged folder is moved out of the library's Projects folder."
- Test changed: `StatusBanner.test.tsx` "FR-803 (R796, R798 2)…". It pins the new sentence and failed first against the old one.

### 3. A record that cannot be opened (Minor 4)
- `readProjectRecord` (`state.ts:133`):
  - `EISDIR` is `damaged` ("a folder");
  - `EACCES`, `EPERM`, `EIO`, `ENXIO`, `ENODEV`, `ESTALE`, `ELOOP` and `ETIMEDOUT` (`RECORD_CANNOT_BE_OPENED`, `state.ts:113`) give `unreadable`;
  - any other code (EMFILE and the like) is thrown, as before.
- The loader pushes a new kind, `project-record-unreadable` (`audit-store.ts:83`, `state.ts:699`). Its detail is "a project folder's record file (project.json) could not be opened (<code>); that project was not opened and nothing in its folder was changed".
- A folder that cannot be opened is treated as a damaged one everywhere: in `damagedProjectFolders` (markers left), in `leftOut`, in the service's `place` (`apps/library-service/src/state.ts:2277`), in the UI sentence (`StatusBanner.tsx:226`) and in the CLI (point 7).
- New sentence, word for word: "A project's folder in this library could not be read, because its record file (project.json) could not be opened: {the folder's name}. The other projects are not affected. Nothing in that folder has been changed. Check that the file can be read (its permissions, the disk it is on), then open the library again."
- Tests:
  - EISDIR, through a real folder: "a folder" added to the five-shape `it.each`. It failed first with `EISDIR: illegal operation on a directory`.
  - The other codes: the loader has no file-system seam, so EACCES is tested by a test that runs only as a non-root user (`it.skipIf(asRoot)`, found by `pnpm test:nonroot`'s pattern). It is in `damaged-project.test.ts` and in `apps/library-service/src/damaged-project.test.ts`. I ran both as `nobody` through `setpriv`, as the script does: they failed first (EACCES at the opening; no `place`) and now pass. EPERM and EIO are not tested: there is no seam.
  - `StatusBanner.test.tsx` "R798 3…": it failed first.

### 4. `appendResolve` refuses on a damaged record (Minor 3)
- `repo/pending-writes.ts:318` passes `onDamaged` and throws: "the project's record file (project.json) is damaged (…); the choice is recorded, and nothing was written in its audit log". For a record that cannot be opened, the message says "could not be opened (<code>)" instead. This is an internal message, which the service answers as it answers any unknown error; it is not a new sentence on screen.
- Test: `pending-writes.test.ts` "R798 4…". It uses a record of the wrong shape with its id kept, because a torn record already makes the marker invalid. It failed first: the promise resolved and `txn.resolve` was appended. It now checks that the resolve is refused, that the audit log is unchanged and that the marker is kept.

### 5. An interrupted change in a damaged folder is not offered (Minor 5)
- One rule, `leave` (`repo/repo.ts:682`): a readable marker whose folder is left out. An unreadable marker is still reported, as before.
  - At the writable opening the rule is unchanged.
  - At the read-only opening such markers are subtracted from the count (`repo.ts:726`).
  - `pendingWrites` leaves them out (`pending-writes.ts:184`, `leftWithItsFolder` at 197, by the opening's warnings).
- Test: `damaged-project.test.ts` "R798 5…". It failed first: the list held the marker.
  - While the folder is damaged, the list is empty and a read-only opening beside it counts nothing.
  - Once repaired, a read-only opening counts "1 interrupted change(s)…" and lists it.
  - The next writable opening rolls it back (`rolled-back-incomplete-write`, `half-made.txt` gone). This is the review's P1, kept as a test.

### 6. Two lines no test held (Minors 1, 2)
- `damaged-project.test.ts` "R798 6…": a choice to roll back is recorded (crash `before-changes`) for a marker in the damaged folder.
  - Proved by mutation: with `if (leave?.(i)) continue;` removed from `completeRecordedResolves`, it fails (the folder's hashes differ). Restored.
- `backup-root-gone.test.ts` "R798 6…": `failBackup` with `stateWrite` renames the root away inside the failure's state write.
  - Proved by mutation: with `writeState` back to `mkdir(dir, { recursive: true })`, it fails (the old place exists). Restored.

### 7. The CLI names the folder (Minor 8)
- `apps/cli/src/commands/common.ts`:
  - `IntegrityView.place` (line 23) is set for the two kinds (line 34);
  - the stderr line is `Warning: Projects/<visible(name)>: <detail>` (line 58), through `visible` (`output.ts`, FR-651), so a newline, ESC or bidi character in the name is an escape and the warning stays one line;
  - `--json` carries `place` (through `jsonVisible`).
- Test: `cli.test.ts` "R798 7…". Two damaged projects, one folder renamed by hand to hold `\n\x1b[2J‮`.
  - It failed first: the two lines were identical ("Warning: library: …").
  - It now checks two different lines, each naming its folder, and no raw control character.

### 8. What the app itself leaves under `Projects/<name>`: found, and nothing to mend
- **Delete a project:** the app has no such operation (no engine call, no route).
- **Retention destruction** (`destroyRaw`): the files go and a certificate goes in `retention/`. The project keeps its `project.json` and loads.
- **Interrupted creation** (and a restore's staging): the staging is `Projects/.creating-<id>`. It is hidden, so it is skipped, and the writable opening sweeps it.
- **Split move:**
  - The moved folder keeps its record and gets `MOVED.json` (`projectMovedAway` skips it before the record is read).
  - "Delete old copy" removes the verified files and removes `MOVED.json` only when nothing is left in the folder. Then the emptied folders are removed, so the folder goes.
  - A deletion cut short leaves `MOVED.json`, so the folder is still skipped.
- **The other shapes:** no app path leaves a folder with only `audit/`, only `retention/` or only `keys/`. Only `audit/` would count as a mark.
- Test, through the engine's own calls (`createProject`, `destroyRaw`, `executeMove` with `excludeProjectIds`, `deleteOldCopy`), opening after each: no `project-record-*` warning, and the rebuild and the check have no error. The interrupted creation's staging is laid out by hand as a crash leaves it: `createProject` has no crash seam. The test passed at once: it guards, and nothing was changed. `PROJECT_MARKS` is unchanged and the six damaged shapes are still detected.

### Existing tests changed
- `StatusBanner.test.tsx` "FR-803…": the sentence (point 2).
- `damaged-project.test.ts`: the `it.each` list gained "a folder" (point 3), and `afterEach` also clears `seams.failUndo`.

### NEEDS A RULING
1. **"As at the base" for a record that is MISSING in a folder the opening did not say** (deleted while the library is open). The base said nothing of a folder without `project.json`: the check skipped it, and the rebuild skipped it and dropped its rows. I give it an error row, `project.json: missing`, like the other damaged shapes, and the rebuild keeps the held project's rows. This follows the ruling's "the error row", but it differs from the base in that one row. The alternative is no row, with the rows kept. Recommendation: keep the row.
2. **An encrypted, unlocked project damaged after the opening:** the rebuild keeps its outline rows, but its in-memory rows are not reloaded (`reloadUnlocked` reads the record from disk) until the library is opened again. Recommendation: leave it; it is a narrow case.

### Found that the brief did not expect
- `planMove` refuses while a `Projects/.creating-<id>` staging folder is present, naming the hidden folder ("…repair or remove them first: Projects/.creating-…"). `move.ts` `readProjects` does not skip hidden folders. The writable opening sweeps such a folder, so in practice it is seen only while a creation or a restore is running. This is a move rule; I did not change it.
- The CLI's `Warning: <project name>: …` line puts a project's name through `visibleLines`, not `visible`. A project name holding a newline would therefore make two lines. This predates the batch, and I did not change it.

### Runs (single files, `nice -n 10`; last summary line)
- library:
  - new and changed files: `repo/damaged-project.test.ts` 16 passed, 1 skipped as root; all 17 pass as `nobody`. `export/backup-root-gone` 4/4; `repo/pending-writes` 23/23.
  - files that import the changed code: `reconnect` 61/61; `index/index` 60/60; `index/rebuild-interrupted` 13/13; `job-journal` 28/28; `library` 35/35; `repo/repo` 63/63; `repo/pending-writes-close` 14/14; `repo/txn-completion` 9/9; `repo/lock-pending` 3/3; `repo/attention` 34/34; `repo/stray-files` 1/1; `repo/closed-library` 6/6; `repo/recovery-code` 31/31; `repo/rollback-rerun` 30/30; `repo/txn-temp-sweep` 11/11; `move` 170/170; `export/restore-governed` 77/77; `retention` 23/23; `export/backup` 23/23; `import/watch` 144/144; `repo/close-guard` 942/942.
- library-service: `damaged-project` 1 passed, 1 skipped as root; 2/2 as `nobody`. `log-fields` 13/13; `integrity-progress` 4/4; `server` 169 passed, 1 skipped (the skip is already in the file).
- ui: `StatusBanner` 84/84; `Library` 53/53.
- cli: `cli.test.ts` 44/44.
- Typecheck: `@ao/library`, `@ao/library-service`, `@ao/ui` and `@ao/cli` are clean.
- Not run: `repo/lock-mid-read.test.ts` (about 1,300 to 2,000 s; left for the coordinator's full run).
- The non-root runs used `setpriv` as `nobody`, in a private HOME folder that I made and then removed.

## The old copy of a move (second look S1)

Commit 61401d4 (on c390032, branch `r22-e-engine`, not pushed).

**What changed.** `packages/library/src/repo/state.ts:151` (`readProjectRecord`): when `project.json` is missing and the library's top `MOVED.json` is a file (the mark by which `openLibraryInternal`, `library.ts:292`, opens it read-only as "moved"), the folder is `none` — not a project, not said — as at e793996. The import of `MOVED_MARKER` is at `state.ts:20`. A `project.json` that exists and is torn, not JSON, of the wrong shape, empty or a folder is still read and said, also in an old copy. Outside an old copy the missing-record rule is unchanged. The one rule is shared, so the opening, the index rebuild, "Check library" and `damagedProjectFolders` all follow it.

**Tests** (`packages/library/src/repo/damaged-project.test.ts`, describe at :453):
- :478. A whole move (`executeMove`), a note added to the old `Projects/Field/Sources`, `deleteOldCopy`, then the old root opened. The test checks that it is read-only/"moved", that there is no `project-record-damaged`/`-unreadable` warning, and that the note is untouched. It failed first, with `project-record-damaged` for `Projects/Field`.
- :497. A deletion cut short, built by hand, because the deletion has no crash seam (`moveSeams.unreadableDir` only fails the scan, before anything is deleted). The state is the top `MOVED.json` plus `Projects/Field/Sources/` with no `project.json`, governance or audit. The test checks the same things and that the folder is unchanged. It failed first, the same way.
- :514. Guard: a torn `project.json` in an old copy is still said. It passed before and after, as a guard should.
- Guard: the existing ordinary-library "missing" case (the `it.each(DAMAGES)` test) still passes, unchanged.

**Other things the app leaves behind.**
- A split's `deleteOldCopy` keeps a moved project's own `MOVED.json` while anything of that folder is left (`move.ts`, `removeMarker` only when nothing is left). So `projectMovedAway` keeps skipping such a folder; this is seen by reading the code only.
- Not checked: the destination of a move interrupted while copying (read-only "move-incomplete"). It could hold a project folder with `Sources/` whose `project.json` is not yet copied. That folder would still be called damaged there.

**Runs** (each in the foreground, nice 10):
- library `damaged-project`: 19 passed, 1 skipped (as root)
- `move`: 170/170
- `repo/repo`: 63/63
- `reconnect`: 61/61
- typecheck: clean
- library-service `damaged-project`: 1 passed, 1 skipped

`git status --short` is empty.
