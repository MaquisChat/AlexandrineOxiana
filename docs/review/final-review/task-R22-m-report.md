# Round 22, batch M — report (FR-797, FR-799, FR-804)

Worktree `.claude/worktrees/kg-4`, branch `r22-m-move-export`, base e793996. Head **0204501**. Three commits, one per item, not pushed. `git status --short` is empty.

| Commit | Item |
|---|---|
| e8b52c3 | FR-797: the project export's note tells unread files from located ones |
| c71e3f3 | FR-804: the bibliography's and the copy's refusal in an unencrypted project |
| 0204501 | FR-799: the remaining library forgets the moved backups at its next writable opening; R779's count |

Every new test was run against the old code first and failed for the right reason (shown below).

## FR-797 — the project export's note

**What I found.** It still held. `project-export.ts` counted every original that `mayHaveLocation` called located into `omittedLocated`, including a file whose details could not be read (`readFailed`).

**What I built** (`packages/library/src/export/project-export.ts`):
- The re-read keeps the extraction and also asks `locationUnread` (the same test FR-787 uses, `import/resolve.ts:716`). An unread file is counted in `omittedUnread` (:581, :650-653). A located file is still counted in `omittedLocated`.
- The note has its own sentence for unread files (:703-707).
- `omittedFiles` (the result and the audit's `export.project` details, :725, :731) is `omittedLocated + omittedUnread + omittedDestroyed`. The count is the same as before. My first version dropped the unread files from this count, and the new test's `omittedFiles` assertion caught it.
- The files left out are the same as before.

**Tests** (`project-export.test.ts`, "FR-797…", four rows: only located, only unread, both, none). The exif reader is answered from each file's own marker (`setExifReaderForTests`). Each row checks the exact location notes, the PNGs exported, and `omittedFiles`. "only unread" and "both" failed first ("3 files with a location were left out…"). After the first mend, the `omittedFiles` assertion failed (expected 1, got 0) until the count was restored.

## FR-804 — the refusal in a project that is not encrypted

**What I found.** Core's `toCslItem` throws `ParticipantCodeMissingError("no-names")` whenever the name map is empty. An unencrypted project has no map, so it got the "no name recorded … yet" sentence. The reference export decides first by `rules.keepsNameList` (`refman-export.ts:482`): no list, plus participants, gives no-list.

**What I built:**
- `packages/core/src/citation/csl-map.ts:96-98`: the reason type gains `"no-list"`. Core never throws it: only the caller knows whether the project keeps a list.
- `packages/library/src/export/bibliography.ts`:
  - `Prepared` carries `keepsNameList`.
  - `cslItemOf` wraps `toCslItem`. A `ParticipantCodeMissingError` for a source with participants, in a project that keeps no list, is re-thrown as `no-list`.
  - It is used by `citeSources` and `exportBibliography`. This is the reference export's decision, in the same order.
- `apps/library-service/src/errors.ts:171-178`: `no-list` maps to the new sentence (409 CONFLICT). The sentence lives once, here, beside the existing two. The screen shows the service's message, and no UI file holds these sentences.

**Tests:**
- `refman-participants.test.ts` "FR-804…": OPEN_GOV (unencrypted), P-001 linked to an interview. The reference export excludes it with `PARTICIPANT_NO_LIST_NOTE`. `exportBibliography` and `citeSources` reject with reason `no-list`. A book is still cited. Failed first: `expected 'no-names' to be 'no-list'`.
- `fieldwork-governance.test.ts`:
  - "FR-804: a project that is not encrypted…": `toApiError(no-list)` gives the new sentence. Failed first: it gave the "no participant code" sentence.
  - "FR-804: through the routes…": `POST /bibliography` and `POST /cite` give the new sentence in the unencrypted project, and the unchanged "no name recorded" sentence in an encrypted project with no name recorded. Failed first: the unencrypted project got the "no name recorded" sentence.

## FR-799 — the backups left behind by a split move

**Part 1. What I built:**
- **The record** (`export/backup.ts`, `MOVED_AWAY_RECORD = "backups-moved-away.json"` in the remaining library's `Backups/`). Its content is `{ "formatVersion": 1, "forget": [backup file names] }`: names only, each checked with `isBackupFileName`, and no path.
  - `recordMovedAwayBackups(root, files)` writes it with `writeFileAtomic`. It keeps the names of a valid record not yet acted on.
- **The delete** (`move.ts`, `deleteOldCopy`, split only). Before any moved backup is removed, the record is written with every moved backup in the move's verified list.
  - If the record cannot be written, no moved backup is removed. They are reported as `kept`, so the copy stays as "remains". This is the fail-closed choice.
  - With the remaining library open here, round 21's `forgetMovedAwayBackups` runs as before, and then the record is acted on at once.
- **The opening.** `repo.ts` gains a library-level hook, `onLibraryOpened`. It runs once at every writable opening, before the projects' hooks, whatever the projects' state. `backup.ts` registers `forgetRecordedMovedAwayBackups` on it. That function:
  - does nothing in a read-only library;
  - of the recorded names, forgets only those whose file is gone, through the library's own writers:
    - the state's notes of the projects they belonged to (their owners read from this library's manifest or `owners`; only projects this library does not hold; owners kept, as a prune keeps them);
    - then the manifest entries, via `forgetMissingBackups`;
  - then removes the record, only while it is still the one acted on;
  - removes a torn or foreign record (bad JSON, another format, a name that is not a backup's name) and forgets nothing;
  - leaves a record it cannot read (an I/O error) in place.
- **Crash-safety.**
  - The record is written before any removal. The opening forgets only names whose file is absent, so a kill before or between removals forgets nothing that still exists.
  - A kill in the opening's pass leaves the record, so the next opening repeats the pass. Repeating it changes nothing that the first pass already did.
  - Seams: `moveSeams.crashInDelete` and the backup crash point `"moved-away-before-record-removed"`.

**Part 2 (R779). What I found:**
- The path: the old place's manifest is torn or missing, and the state has no owner for A's backups.
- The split cannot tell whose the backups are, so they stay at the old place.
- The remaining library opens and rebuilds its manifest from the backups themselves, which name A.
- At delete, `ownerOf` now finds A, so the "could not be matched" count skips them.

**The mend** (`move.ts`, the count in `deleteOldCopy`) counts at the right moment. A backup also counts when its owner is a moved project but it is not in the move's verified list (it was never moved). It needed no new sentence: the existing one covers it.

**Tests** (`move.test.ts`, in "FR-682…", all six failed first):
1. Delete with the remaining library closed. The record holds exactly A's names, with no `/` and no temp path, and the manifest is unchanged. Opened writable later: A forgotten, A's notes gone, B's entries and the owners unchanged, record removed. Then a later backup, a prune (keep 1) and a restore work. Failed first with ENOENT on the record.
2. Read-only opening (another device holds the lock): the Backups folder is byte-identical, and B's list is intact. Writable opening afterwards: forgotten, record removed. Failed first: the manifest still listed A.
3. Kill points in the delete: after the record and before any removal, and after one removal. On opening, what is still there is listed and what is gone is not, and the record is removed. The delete is then done again (`{confirm: true}`); on the next opening only B is listed. Failed first: the delete resolved instead of crashing.
4. Kill in the opening's pass after forgetting: the record stays and the forgetting holds. The next opening removes the record. Failed first: the crash point was never reached.
5. A torn record, a format-2 record, and a record naming `../Projects/…`: each is removed, and the manifest and state are byte-equal. Failed first: the record stayed.
6. R779: a torn manifest and A's owners removed, the split, the remaining library opened (its list rebuilt, A's backups listed under A), then the delete. The warning is "3 backups … could not be matched … left where they are." Failed first: no warning.

## Researcher-visible sentences, new or changed (word for word)

FR-797, new; the located sentence is unchanged:
- "1 file whose details could not be read was left out: the app treats it as if it had a location, this project hides locations and no viewing copy without the location exists yet."
- "N files whose details could not be read were left out: the app treats them as if they had a location, this project hides locations and no viewing copy without the location exists yet."

This is my proposal, built from the existing words ("details could not be read", "treats it as if", R770) and the located note's own ending.

FR-804, new (fixed by the brief):
- "These sources involve a participant, and this project keeps no list of participants' names, so the app cannot tell which names to replace, and they cannot be cited."

FR-799: no new sentence. The existing "{N} backups in the old library's Backups folder could not be matched to a project and were left where they are." (and its singular) now also covers R779's case.

## Existing tests changed

None. Only new tests were added, plus two lines in `move.test.ts`'s `afterEach` that reset the two new seams.

## NEEDS A RULING

1. **FR-799, the record that cannot be written.** I chose to keep the moved backups (reported in `kept`) rather than delete them with the books left stale.
   - Option (a), as built: the disk and the books never disagree. The old place keeps those backups, and a later "Delete the old copy" can take them.
   - Option (b): delete anyway, which is the old behaviour.
   - Recommendation: (a).
2. **The library-level open hook is new** (`onLibraryOpened` in `repo/repo.ts`). The only per-project hooks that existed are skipped when every project is locked or recovery is pending. The brief asks for "the next writable opening", which they cannot guarantee. Please confirm this placement.

## Found that the brief did not expect

- The project export's `omittedFiles` (in the result and the audit) must still count unread files. A naive split of the counter drops them. Kept equal.
- In the service-route test of FR-804, an identifiable source in the test project's rules is withheld (200, nothing cited), so the test uses a non-identifiable interview. The library tests show the identifiable path's reasons.
- `writeFileAtomic`'s temp file for the record (`backups-moved-away.json.tmp-…`) is not swept by the backups' own temp sweep, the same as for the manifest's and the state's temp files.

## Runs (last line of each; all at `nice -n 10`, one file at a time)

- `@ao/library`:
  - project-export.test 24 passed
  - project-export-read-fails 4
  - project-export-anchors-locked 2
  - closed-reads 3
  - restore-governed 77
  - refman-participants 18
  - lock-guards 7
  - lock-mid-read 44 (after FR-797; and 44 again after FR-804)
  - key-read-race 32
  - bibliography.test 33
  - move.test 176
  - backup.test 23
  - backup-manifest-d15 13
  - backup-closing 5
  - backup-state-closing 6
  - backup-r138 20
  - backup-read-fails 1
  - backup-governed 23
  - retention-old-copies 41
  - reconnect 61
  - kept-warnings 13
  - library.test 35
- `@ao/core`: citation.test 129 passed.
- `@ao/library-service`: fieldwork-governance 28, move-finish 49, open-library 26.
- Typechecks: `@ao/core`, `@ao/library` and `@ao/library-service` are clean.

## Fix round (Ruling R799)

Fresh implementer. Same worktree and branch. Base of the round 0204501, head **f5e7167**. Four commits, one per point, not pushed. `git status --short` is empty.

| Commit | Point |
|---|---|
| b6e230e | 1 (I1): the record cannot be written → the moved backups are deleted all the same |
| 6d050c2 | 2 (Minor 2): a moved project's notes are forgotten only when none of its recorded backups is left |
| defb92c | 3 (Minor 1, Minor 4): a record that is not ours is put aside safely |
| f5e7167 | 4 (Minor 3): FR-797's sentence, fixed wording |

### 1. The record cannot be written
- `move.ts:1719-1731`: the record is still written first. A failure is caught and the deletion goes on as at the base; the `!backupsRecorded → kept` branch and the `backupsRecorded` flag are gone. The comment says why.
- Seam: `moveSeams.fail = { at: "moved-away-record" }` (`move.ts:249`, `:254`, thrown at `:1727` before the write), the seam the move's other write-failure tests use.
- Test `move.test.ts:2611` "FR-799 (R799 1) …": three runs — record written; its path made a folder; the seam. In each: `kept` is `[]`, the moved backups are gone from the old place, B's stay. With no record the manifest is unchanged (stale names, as at the base) and the folder is still a folder. `{filesDeleted, kept, warnings}` of the folder and seam runs equal those of the written run. Failed first in both failing cases (`folder: expected [ …(2) ] to deeply equal []`; reordered to run the seam case first: `fails: expected [ …(2) ] …`).
- The branch is held: with the `.catch` removed the test fails (`EISDIR … rename … backups-moved-away.json`); restored.

### 2. Notes forgotten only when none of the project's recorded backups is left
- `export/backup.ts:1708-1724`: the pass splits the recorded names into present and gone, and a project's notes are forgotten only when no present recorded name belongs to it. The manifest is still forgotten name by name (gone only).
- Test `move.test.ts:2591` "FR-799 (R799 2) …": kill after one removal, with notes. After the opening A's notes are exactly as before; after "Delete the old copy" again and another opening they are gone; B's unchanged. Failed first (`expected { failures: undefined, …} to deeply equal { failures: { …(2) }, …}`).

### 3. A record that is not ours
- `export/backup.ts:1638-1683` (`readMovedAwayRecord`): `lstat` first. Not a file (folder, link) → new state `not-a-file`: ignored and left, with the comment at the read (`:1651-1655`); the pass and the removal step return on it (`:1702`, `:1734`). Larger than 1 MB (`MOVED_AWAY_RECORD_MAX_BYTES = 1024 * 1024`, checked on the size and on the bytes read) → invalid. Names with a control character (`/\p{Cc}/u`, NUL, BEL and DEL included) are dropped before the check; every other invalid name still makes the record invalid, as before.
- Tests (`move.test.ts`):
  - `:2676` control characters: NUL, BEL and DEL names beside A's two → A forgotten, record removed. Failed first (the list still held A's three entries… `expected [ …(3) ] to deeply equal [ Array(1) ]`).
  - `:2688` 1 MB + 1 byte, valid JSON naming A's gone backups → record removed, manifest and state equal, A still listed. Failed first (A forgotten).
  - `:2705` a folder (with a file inside) by the record's name → the opening succeeds, `listBackups` works, Backups byte-identical, the folder and its file left. **Passed at once**: the old code already left it (EISDIR → "unreadable"). Kept as a guard; it cannot tell "not-a-file" from "unreadable", which act the same.

### 4. FR-797's sentence
- `export/project-export.ts:703-707`. Test constants changed in the batch's own test `project-export.test.ts:337-339`; "only unread" and "both" failed first with the old sentence.

### Sentences new or changed (word for word)
- "1 file whose details could not be read was left out: the app treats it as if it contained location data, and this project hides locations."
- "{N} files whose details could not be read were left out: the app treats them as if they contained location data, and this project hides locations."
- No other. FR-804's sentences, the located sentence and `omittedFiles` are unchanged. "The old copy was deleted." is now true when the record cannot be written.

### Existing tests changed
- `project-export.test.ts` FR-797's `UNREAD_ONE`/`UNREAD_TWO` (this batch's own test): the ruled wording.
- None of the base's.

### NEEDS A RULING
None.

### Found
- A folder by the record's name also makes the record's write fail, so a later split's delete then goes on without a record (point 1's path); the folder stays as ruled.

### Runs (`nice -n 10`, one file at a time; last line)
- `@ao/library`: move.test 181 passed; project-export.test 24; backup.test 23; backup-closing 5; backup-governed 23; backup-manifest-d15 13; backup-r138 20; backup-read-fails 1; backup-state-closing 6; closed-reads 3; project-export-anchors-locked 2; project-export-read-fails 4; refman-participants 18; restore-governed 77; restore-lock-state 15; retention-check-unmade 1; retention-r147 37; retention-restore 9; library.test 35; retention-old-copies 41; kept-warnings 13; retention 23; retention-closing 10; reconnect 61; destruction-reading 4; lock-guards 7; lock-mid-read 44; key-read-race 32; restore-sealed-purposes 12; recovery-code 31; review-held 67; audit-reasons 32; in-library 34; index.test 60.
- `@ao/library-service`: move-finish 49, open-library 26, close-during-attach 14.
- Typecheck `@ao/library`: clean. No log call added or touched; `@ao/core` and the service's code unchanged.
