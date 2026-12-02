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
