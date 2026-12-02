# Round 22, batch M — review (FR-797, FR-804, FR-799)

Worktree `.claude/worktrees/kg-4`, branch `r22-m-move-export`, range e793996..0204501. `git status --short` was empty at the start and is empty at the end (every probe removed, every mutation restored with `git checkout --`).

## Verdict: READY WITH FIXES

FR-797 and FR-804 hold as built. FR-799's record, hook and count work in every case I built. The exception is the case the report put under NEEDS A RULING (the record cannot be written). There the moved backups stay at the old place and nothing tells the person.

## Important

**I1. When the record cannot be written, the moved backups stay at the old place, nothing says so, and nothing offers the delete again.** `packages/library/src/move.ts:1720-1725` and `:1762-1766`.
- **What happens.** `recordMovedAwayBackups` fails, so every moved backup goes to `kept` and `warnings` stays empty. The screen (`packages/ui/src/screens/MoveLibrary.tsx:252`) shows only "The old copy was deleted." The copy is marked deleted with `remains`. `listPendingOldCopies` drops deleted copies (`old-copies.ts:426`, "not offered again"), and the service has no `{confirm: true}` path. So the brief's assumption that "a later 'Delete the old copy' can take them" does not hold.
- **Why it matters.** The moved project's full backups stay in the remaining library's folder with no word. The realistic cause is a full disk, which is exactly when removing them would help.
- **How I know.** Probe: I made `Backups/backups-moved-away.json` a directory before the delete. The result was `{"filesDeleted":10,"kept":["Backups/A … 1530.zip","Backups/A … 1730.zip"],"warnings":[]}`. Both A backups were still on disk, `listPendingOldCopies` returned `[]`, and a second `deleteOldCopy(…, {confirm:true})` was refused.
- **Not tested.** Mutation: I removed the `!backupsRecorded → kept` branch, and all 176 tests in `move.test.ts` still pass.
- **Smallest fix.** Keep option (a) but say it. Add a warning when moved backups were kept because the record failed, for example "N backups of the moved projects were left in the old library's Backups folder, because the app could not note them for that library; delete them by hand or try again." Add a test that writes no record and asserts both the kept files and the warning. The other choice is option (b), deleting anyway. Either way the coordinator must rule, because the screen's sentence is false today.

(The move's "All {N} files were copied and verified." is said at move time and is unaffected: still true.)

## Minor

**M1. A record that can never be removed** (`backup.ts:1683`).
- A hand-edited record with a name containing NUL matches `BACKUP_NAME`, because `.+` accepts `\0`. `isThere` then throws a non-ENOENT error, the hook swallows it, and the record stays forever. Every valid name beside it is then never forgotten either. A record that is a directory (EISDIR, treated as "unreadable") also stays forever.
- In neither case does the opening fail, nothing is written, and nothing outside `Backups` is touched.
- How I know: PROBE2 cases "nul", "nul+valid" and "dir". Each gave `recordLeft=true` with the manifest and the state unchanged.
- Fix: in `readMovedAwayRecord`, treat a name with a control character as invalid. Treat a record that is not a file as invalid.

**M2. A moved project's notes are forgotten while one of its backups is still there** (`backup.ts:1684-1694`).
- The pass forgets ALL of the moved project's notes (failures, undestroyed, destructionProblems, retries, oldCopiesUndestroyed) as soon as ANY one of its recorded backups is gone. This includes the kill-between-deletions case. Another backup of that project is then still present and listed, and the service offers no way to redo the delete.
- This is round 21's rule, now reached in more cases.
- No test sees it. Mutation: with `gone` set to every recorded name whether present or not, the 6 FR-799 tests still pass, because the manifest is protected separately by `forgetMissingBackups`. The notes are not.
- Fix: forget a project's notes only when none of its recorded backups is still present. Add a test for this in the kill after=1 case.

**M3. The FR-797 sentence promises a viewing copy** (`project-export.ts:705`).
- "…and no viewing copy without the location exists **yet**." R770 removed exactly this promise from the unread note, because the media helper may never read such a file. The word "yet" puts it back.
- It also says "as if it had a location", where `LOCATION_UNREAD_REASON` (`import/common.ts:29`) says "as if it contained location data". The R770 refusal in `mutate.ts` does use "had a location", so the house has both wordings.
- Fix: drop "yet" for the unread note, or rule that it stays.

**M4. A huge record is read whole and checked name by name** (`backup.ts:1646`, `:1683`).
- There is no size or count limit, and this runs inside every writable opening. A foreign multi-MB record would slow that opening once, after which it is acted on and removed.
- Fix: cap the record's size (for example 1 MB) and treat anything larger as invalid.

**M5. The record's temporary file is never swept.**
- A kill during `writeFileAtomic` leaves `backups-moved-away.json.tmp-<hex>` in `Backups/`. Nothing trips on it: `rebuildManifest` filters by `BACKUP_NAME`, only `backup.ts` reads the folder, and the next write uses a fresh random name.
- It stays for good, and a later whole-library move copies it.
- Same as for the manifest and state temp files (pre-existing). Listed, not ruled.

## Checked and holding

- **FR-799 record content.** Names only, sorted, merged with a valid earlier record (PROBE4: an earlier name was kept beside A's two). Written before any removal, and the delete writes nothing to the books.
- **Foreign records.** Empty, `null`, `[]`, `forget` as a string, an absolute name, a name with `..\\`: each was removed, the manifest and the state were byte-equal, and nothing was forgotten (PROBE2). `name === basename(name)` rejects `/`. A backslash name resolves inside `Backups/` and forgets nothing.
- **A record naming a backup that still exists** (B's): kept on disk and in the list, B's notes unchanged, record removed (PROBE3).
- **The hook** (`repo.ts:853`):
  - It runs only when `library.mode === "read-write" && !noHeal`, after per-project recovery, and before and regardless of the projects' locked or pending state.
  - `listProjects` includes locked projects, so a locked project here keeps its notes.
  - An exception is swallowed and nothing is logged.
  - With no record, it costs one `readFile` that gets ENOENT per writable opening.
  - A read-only opening writes nothing (the implementer's test).
  - An opening that fails earlier never reaches it, so the record stays.
- **No new `mkdir`.** The new code adds none. The hook reaches the existing writers (`writeManifest` at `backup.ts:353` and `editStateNow` at `backup.ts:591`, both `mkdir recursive` on `Backups/`) only when a record exists, so `Backups/` exists.
- **A build without this change.** It ignores the record (not a backup name). A whole-library move copies the record, and the new place then acts on it correctly.
- **R779.** The count is said at delete time. It covers a moved project's backup that the rebuilt list attributes to that project but that is not in the move's verified list. The files are checked with `lstat` at that moment, so the count is true when said. The wording says "could not be matched to a project", while the remaining library's rebuilt list does match them to the project: accepted by the brief.
- **FR-797.** The decision is unchanged (`copyOut` if and only if `!located`). `omittedFiles` in the result and the audit counts located + unread + destroyed, as before. A project that does not hide locations (`keep`) never reaches this path. The four test rows run in an encrypted project.
- **FR-804.**
  - Same order and condition as `refman-export.ts:480-492`: `!keepsNameList && participantIds.length > 0` comes first, otherwise the core reason is kept.
  - `csl-map.ts` changes only a type; core's citation tests pass (129). `toCslItem`'s only other callers are in `refman-export.ts`, which is untouched.
  - The new sentence lives once (`errors.ts:176`), and no UI file holds any of these sentences.
  - Library and service tests cover both routes, encrypted and not.

## Kill points (FR-799)

| Kill point | Next writable opening | Seen by |
|---|---|---|
| Before the record | No record; books stale as before this batch; nothing deleted | reading |
| After the record, before the first deletion | All present → nothing forgotten; record removed | implementer test (after=0) |
| Between deletions | Gone ones forgotten, present ones listed; record removed (but the project's notes are all forgotten: M2) | implementer test (after=1); M2 mutation |
| After the deletions, before markPendingDeleted / audit | All gone → forgotten; record removed; a repeated delete rewrites a record that forgets nothing more | reading |
| During the opening's forgetting (between notes and manifest) | Repeated: owners come from the manifest or `owners`, so the notes and the manifest are forgotten again; idempotent | reading |
| After forgetting, before the record's removal | Record stays; next opening removes it; nothing more forgotten | implementer test |
| During the record's own write | Temp file left (M5); no record exists and nothing was deleted yet (the process died before any removal); stale books as before | reading |

## Mutations (each restored)

| Mutation | Result |
|---|---|
| `onLibraryOpened` hook made a no-op | 5 of the 6 FR-799 tests fail (R779's passes, as it should) |
| R779 condition back to `owner !== undefined` | the R779 test fails |
| FR-804 re-throw as `no-list` removed | the library test and the service route test fail |
| FR-797 unread counted as located | "only unread" and "both" fail |
| Fail-closed `!backupsRecorded → kept` removed | **nothing fails** (I1) |
| Hook forgets notes for every recorded name, present or not | **nothing fails** (M2) |

## Runs (single files, `nice -n 10`)

- `@ao/library`:
  - move.test 176/176
  - backup.test 23
  - project-export.test 24
  - bibliography.test 33
  - restore-governed 77
  - retention-old-copies 41
  - library.test 35
  - refman-participants 18
- `@ao/core`: citation.test 129.
- `@ao/library-service`: log-fields 13, move-finish 49, fieldwork-governance 28.

## Not checked

- A real full disk or a read-only volume. A directory standing in for the record was used instead; I ran as root, so `chmod` would not block.
- An older build opening the library with a record present: checked by reading only.
- A real Mac.
- The screen in a UI test. Its text was read from `MoveLibrary.tsx`.
- Whether the retention destruction's retry for an old place relies on the notes M2 forgets.
