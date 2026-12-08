# FR-846: a destroyed file in the source panel's "Files" list (design)

Base read: worktree `.claude/worktrees/kg-join`, branch r27-join, commit 4a42077. All paths below are relative to that worktree.
Owner's decision (relayed): "show as destroyed, but give an option to remove it by right clicking".

## 0. Facts found

### Where the list is drawn and from what
- The "Files" heading and list: `packages/ui/src/screens/SourceDetail.tsx:730-742`. Each row is
  `<UserText>{baseName(a.path)}</UserText>` and a muted span `[a.kind, formatBytes(a.bytes), a.encrypted ? "encrypted" : ""].join(" · ")` (line 737), then `<AcquiredLine asset={a} />` (line 738; the "Fetched on …" line, lines 130-156). It iterates `file.assets` with no filter on status. A row is plain text: no link, no button, no focus.
- The data: `api.sources.get(projectId, sourceId)` (SourceDetail.tsx:291), served by `GET /projects/:id/sources/:sid` (`apps/library-service/src/routes/sources.ts:228-231`), which returns the whole source record. The screen's `Asset` type keeps unknown fields (`packages/ui/src/api/library.ts:294-304`, `[k: string]: unknown`), so `status` and `destroyedAt` reach the screen today.
- What a destruction leaves in the record: `packages/library/src/repo/destroy.ts:180` replaces the asset by `{ ...a, status: "destroyed", destroyedAt: tx.at }`. Every other field stays: `id, sourceId, role, kind, path, encrypted, sha256, bytes, mime, derivation, acquired, metadata` (schema `packages/core/src/model/asset.ts:28-84`; the comment at lines 54-58 says "the record (path, sha256) is kept as evidence and the destruction certificate names it"). So the row still has a name, a kind, a size and "encrypted"; the size is the size of a file that is gone.
- The same function of the panel already leaves destroyed files out of the pictures (`picturesOf`, SourceDetail.tsx:181-187). Only the "Files" list forgets.

### Where else a destroyed file can appear, and what is shown today
- Reader link: `packages/ui/src/components/ReaderLink.tsx:14-20` with `isReadablePdfAsset` (`packages/shared/src/api/documents.ts:31`) skips destroyed files; content route refuses them (`packages/library/src/asset-content.ts:74`, 404).
- Transcript screen and player: `packages/ui/src/components/TranscriptLink.tsx:19-26` skips destroyed recordings; a recording destroyed while it plays ends with `NO_RECORDING_SENTENCE` "This source has no recording to play. Its transcript is shown below." (`packages/ui/src/components/MediaTicketPlayer.tsx:108`, used at 388).
- Versions of a transcript: destroyed transcripts are left out (`packages/library/src/source-actions.ts:140`).
- Import preview pictures: left out (`packages/ui/src/screens/import/FilePreview.tsx:35`).
- Search index: destroyed files' hashes no longer count as "already here" (`packages/library/src/index/db.ts:411-418`); their text is removed at the destruction (destroy.ts:197-205).
- Exports: a destroyed original is counted as omitted, not copied (`packages/library/src/export/project-export.ts:500, 616-620`).
- "Due for destruction": lists sources with a count, never a destroyed file (`packages/ui/src/screens/GovernanceSettings.tsx:1414-1426`; `destroyable` excludes destroyed, `packages/library/src/retention.ts:184`).
- Destruction certificates (Governance screen): "1 file destroyed on {at} by {actor}." (`packages/shared/src/api/destruction.ts:174-179`, shown at GovernanceSettings.tsx:1577-1583). The certificate file itself lists each file: `assetId, sourceId, role, kind, path, sha256, bytes, encrypted` (`packages/library/src/retention.ts:436-454`).
- So the source panel's "Files" list is the only place found that shows a destroyed file as if present.

### What refers to the file's record after a destruction
- The certificate (by `assetId` and `sha256`, retention.ts:445-452) and the audit entry of the change (`retention.destroy`, `destroyedAssets` ids, destroy.ts:224-232); `tx.record("asset", …)` before/after (destroy.ts:192-195).
- A transcript or viewing copy made from it: `derivation.parents` names the original's id (asset.ts:42-53; used by `goesWithDestroyed` and by SourceDetail.tsx:184).
- Annotations: created against an asset id; a destroyed one is refused (`packages/library/src/repo/annotations.ts:163`); older annotations keep the id.
- Backups: a backup that was being made when a file was destroyed is thrown away, found by reading `status === "destroyed"` on the records (`packages/library/src/export/backup.ts:1400-1404, 1473-1480`).
- Restore: a restored copy keeps destroyed records destroyed and counts them (`packages/library/src/repo/restore.ts:662-680`).
- Re-import: the index drops a destroyed file's hash by the record's status (index/db.ts:413-416).

### What would break if the record itself were deleted (option b below)
- A backup begun before the destruction could commit with the destroyed data inside, because the check at backup.ts:1400 no longer finds the file as destroyed. This breaks "a destroyed file must be gone".
- The re-import check: `provenance.fileHashes` still names the old hash, the destroyed-id filter at index/db.ts:415 no longer removes it, so re-importing the same recording is called "already here".
- A transcript's `derivation.parents` and old annotations point at nothing; the panel's picture rule (SourceDetail.tsx:184) and `goesWithDestroyed` read parents.
- The certificate names an asset id the source no longer has; restore's counting (restore.ts:665-666) loses it.
- Export loses the "omitted" count for that file (project-export.ts:618-620): the person receiving an export is no longer told a raw file was destroyed.

### Every word today about a destroyed thing (to match)
- "Destroy raw data", "Destroy permanently", "Due for destruction", "Nothing is due for destruction.", "Destroy raw data after", "The raw data could not be destroyed." (GovernanceSettings.tsx:465, 1285, 1362, 1414-1418, 1437).
- Confirmation: "… will be overwritten and deleted, with the copies in this app's backups. This cannot be undone. Transcripts and other text made from them are kept." (GovernanceSettings.tsx:1438-1440).
- Certificates: "Destruction certificates", "Destruction certificate", "1 file destroyed on {at} by {actor}." (destruction.ts:150-179).
- Banners: "Review which raw data must now be destroyed or kept.", "… still hold data that was destroyed here." (StatusBanner.tsx:184-186; destruction.ts:12-25).
- Player: "This source has no recording to play. Its transcript is shown below." (MediaTicketPlayer.tsx:108).
- Researcher name: "… the person named on certificates of destroyed raw data." (ResearcherName.tsx:77).
- The app's word is "destroyed" (past participle), and dates are "on {date}".

### Right-click and menus today
- No `onContextMenu` and no "contextmenu" anywhere in `packages/ui/src` or `apps/desktop` (grep, no hits). The app has no right-click menu today.
- The desktop shell does not switch the web view's own menu off: no context-menu setting in `apps/desktop/src-tauri/src/lib.rs`, `library_window.rs`, `closing.rs` (only `.devtools(cfg!(debug_assertions))` at lib.rs:187, library_window.rs:2209, and `.devtools(false)` at closing.rs:55). So today a right click shows the web view's own menu (what it holds per platform: not checked).
- Menus that exist: the annotation "Colour" menu opened by a visible button with `aria-haspopup="menu"` (`packages/ui/src/reader/AnnotationList.tsx:419-433`), a `role="menu"` with arrow keys, Home/End, Escape/Tab to close and an outside press to close (AnnotationList.tsx:555-605); the highlight toolbar menu (`packages/ui/src/reader/HighlightToolbar.tsx:220-224`). A safe-focus yes/no `Question` dialog (AnnotationList.tsx:607-627).
- Row actions elsewhere are visible buttons ("Edit note", "Colour", "Delete", AnnotationList.tsx:411-440; "Try again", SourceDetail.tsx:716). No keyboard shortcut opens a row's actions anywhere.

### How a governed change to one file's record is made today (the model to copy)
- `relinkLinkedAsset` (`packages/library/src/repo/sources.ts:942-988`): `assertWritable`, `assertUnlocked`, `runMutation` (R26 marker), re-read inside the change, `writeSourceFile`, `tx.entity`, `tx.record("asset", id, before, after)`, re-index, op `asset.relink`.
- The audit log screen names an unknown op by its raw name (`packages/ui/src/screens/AuditLog.tsx:62-77`); a plain sentence needs an entry in `PLAIN_OPS`.
- The `Asset` schema is a zod object without `.passthrough()` (asset.ts:28; grep found no `.strict()`/`.passthrough()` in `packages/core/src/model`), so an unknown field is dropped on parse: a new field must be added to the core model.

### Rules that bind
- R26 (LEDGER.md:88): every library change behind the write-ahead marker, audited with its txn id.
- CLAUDE.md: colours from theme tokens only; user and source text through `UserText`; never `innerHTML`.
- Asset comment (asset.ts:54-58): the destroyed record is kept as evidence.

### Round 28 branches
- r28-small-screens (fr-837, 4a42077..81b490c): `apps/browser-extension/src/background.ts`, `packages/ui/src/screens/import/shared.tsx` and tests. No overlap.
- r28-jobs-line (fr-832, 4a42077..HEAD): `packages/ui/src/api/library.ts` (+15), `packages/ui/src/screens/Library.tsx` (+53), `Library.test.tsx`, `packages/ui/src/test/service.ts` (+2), `apps/library-service/src/routes/jobs.ts`, `transcriptions.ts`. Part B/C adds a method to `packages/ui/src/api/library.ts` and possibly to `test/service.ts`: same files, different lines; merge after r28-jobs-line. Part A touches only SourceDetail.tsx and its test: no overlap.

## A. The destroyed row

Before (today):
```
Files
interview-kumasi.m4a.enc  audio · 65 KB · encrypted
consent-form.pdf          pdf · 120 KB
```
After:
```
Files
interview-kumasi.m4a.enc  audio · destroyed on 7 Dec 2026
consent-form.pdf          pdf · 120 KB
```
- Shows: the file name (through `UserText`, as now), the kind, and "destroyed on {date}" from `destroyedAt` with the panel's existing date format (`ACQUIRED_DATE`, SourceDetail.tsx:98, gives "Dec 7, 2026" in "en"; the sketch's day-first form would need a change of locale, so the pick is to use the same formatter as "Fetched on" for consistency). No date in the record: "destroyed" alone.
- No longer shows: the size (it is the size of a file that is not there) and "encrypted" (it describes a stored file). Both stay in the record and the certificate.
- The "Fetched on …" line (AcquiredLine) stays: it is history of how the file came, and still true.
- The name may be dimmed with the muted token class already used (`ao-muted`); no strike-through colour, no new colour. The word "destroyed" carries the meaning, not the look.
- It is not a link to anything (no row is a link today). It is not focusable in part A.
- Destroyed derived files (viewing copies, and transcripts when "with derived" was chosen) get the same row, since they are in the same list.

## B. What "Remove" means

(a) Hide the row by a recorded change to the file's record. A new optional field on the asset, for example `unlisted: { at, by }`, set by one governed change (R26 marker, audited, op for example `asset.unlist`, `tx.record` before/after, modelled on `relinkLinkedAsset`). The service refuses it unless `status === "destroyed"`.
  - Stays: the record (id, name, hash, size, `status`, `destroyedAt`), the certificate, the audit entries of the destruction and of the hiding. Every check that reads the record (backup discard, restore, re-import, export count) keeps working.
  - Later findable: the destruction certificate on the Governance screen names the file (by path and hash); the audit log shows the destruction and the hiding; an export still counts the omitted file.
  - Undo: a reverse change by the same route (`asset.relist`), offered under the list (see E, item 4). Recommended to have it.
  - Cost: a new field in the core model (a full-process change); records written by this version, read by an older app, lose the field on the next write (zod strips unknown keys) and the row comes back: harmless.

(b) Delete the file's record. Breaks: backup discard of a destroyed file (a backup could keep destroyed data), the re-import check, the parent link of transcripts and annotations, restore's counting, export's "omitted" count (see section 0). It also deletes evidence the record keeps on purpose (asset.ts:54-58). Not acceptable.

(c) Hide the row on this computer only, by a screen setting kept in the browser storage of the app (no library change, no audit). Light, no core change; but it is not in the library, so it is lost with the app's data, does not follow the library to another computer, and leaves no trace. It hides nothing that matters either, because the record stays.

(d) No removal at all, but fold the destroyed rows into one line under the list ("1 destroyed file", opened on request). No right click, no library change. Does not do what the owner asked.

Recommendation: (a), with an undo. It is what "remove" means for a person (it stays removed, on every computer), and it keeps every record the safety checks read.

Can "remove" hide something a researcher, supervisor or ethics board needs later? Not with (a) or (c): the row is the only thing hidden. What happened to the file is recorded three times elsewhere and stays there: the destruction certificate (Governance screen, "Destruction certificates", with path, hash, size, date, who), the project's audit log (the destruction and the hiding, each with date and person), and the export's count of omitted files. Only (b) loses evidence.

## C. The right-click menu

- Where: on a destroyed row in the "Files" list of the source panel. `onContextMenu` on the `<li>` of a destroyed file calls `preventDefault()` and opens a small `role="menu"` anchored to the row (same pattern and CSS tokens as the annotation colour menu, AnnotationList.tsx:555-605, Reader.css:491-515). A right click on any other row does nothing new (the web view's own menu as today).
- Item: one, "Remove from list" (see E). When the panel is read-only, the item is shown disabled.
- Confirmation: none, because it can be undone (E, item 4). If the owner chooses no undo, a confirmation is asked (E, item 3).
- After: the row leaves; the focus goes to the "Files" heading (or to the next row); a polite status line says nothing new (the undo line itself is the trace).
- The same action by keyboard (added, not swapped in). Two ways to choose from (question a below):
  - (i) The destroyed row becomes focusable (`tabIndex=0`), and the context-menu key or Shift+F10 on it opens the same menu. No new visible word, but a screen-reader user is not told it exists unless the row carries a description (a new sentence).
  - (ii) A small visible button at the end of a destroyed row (label "More", or a three-dot sign with an accessible name "More actions for {name}"), `aria-haspopup="menu"`, opening the same menu. Found by Tab and by a screen reader; one new word.
  - Recommended: (ii) and also (i): the button for discovery and screen readers, the keys for keyboard users used to them. Both open the one menu.
- Protection of a row whose file still exists: in the screen, only rows with `status === "destroyed"` get the `onContextMenu` handler, the button and the keys. In the service, the new route and library function re-read the record inside the change and refuse (409, nothing written, refusal audited as other refusals are) when the asset is not destroyed, is not in that source, or the project is locked or read-only (`assertWritable`, `assertUnlocked`, as relink does at sources.ts:950-952).

## D. Locked projects, and a destruction while the panel is open

- Locked: the record of an encrypted, locked project cannot be read; the panel calls `onLocked` (SourceDetail.tsx:245-268) and shows no list, so no row and no menu. The service refuses the change when locked (`assertUnlocked`). Not checked: whether a locked project's source GET answers with the locked error in every case (read from the panel's code only).
- Read-only library: the row shows "destroyed on …"; the menu item is disabled (as the panel's other buttons, SourceDetail.tsx:542-545, 716).
- Destroyed while the panel is open: the destruction is done on the Governance screen. The panel shows what it last read until it reads again (it reads on `refreshKey`, `readAgain`, reloads; SourceDetail.tsx:235-316). A row that was live when read has no menu, so nothing can be removed on a stale view. If a hide is asked on a row the service no longer finds destroyed, or finds already hidden, the refusal makes the panel read the record again. Not checked: whether coming back from the Governance screen remounts the panel (Library.tsx:1340 passes `refreshKey={badgesVersion}`).

## E. Sentences for the owner (every new word a person sees)

1. On the destroyed row, after the kind (replaces size and "encrypted"):
   - pick: "destroyed on {date}"
   - "destroyed {date}"
   - "file destroyed on {date}"
   (with no date in the record: "destroyed")
2. The menu item (right click, and the keyboard way):
   - pick: "Remove from list"
   - "Hide from this list"
   - "Remove this line"
3. Only if there is no undo: a confirmation, title and buttons:
   - pick: "Remove this destroyed file from the list? The destruction certificate still names it." Buttons "Remove" / "Keep"
   - "Hide this line? The file stays named on its destruction certificate." Buttons "Hide" / "Cancel"
4. Only with undo: one muted line under the list when rows are hidden, with a button:
   - pick: "1 destroyed file is not listed." / "{n} destroyed files are not listed." Button: "List again"
   - "Removed from this list: 1 destroyed file." Button: "Show"
5. The keyboard way (ii), the button on the destroyed row:
   - pick: "More" (accessible name "More actions for {file name}")
   - a three-dot sign with the accessible name only
6. The audit log line (AuditLog.tsx PLAIN_OPS), else the raw op name shows:
   - pick: "A destroyed file was removed from its source's file list" / refused: "Removing a destroyed file from its list was asked for"; undo: "A destroyed file was listed again"
   - "A destroyed file's line was hidden"

## F. Process class

- Part A (the row's words): lighter process. A screen change in SourceDetail.tsx only; the data is already there.
- Part B (the hide/unhide change) and C (menu wired to it): FULL process. It adds a field to the core asset record (`packages/core/src/model/asset.ts`), a new governed, audited, crash-safe change on a file's record next to destruction evidence (R26), a service route, and an audit-log sentence. It does not touch the destruction itself, the certificate or the policy engine, but it writes the record the destruction checks read.
- Option (c) instead of (a) would keep B and C on the lighter process (screen storage only), at the cost of durability and trace.

## G. Tests first, files, size, split

Part A (SourceDetail.test.tsx):
- "a destroyed file's row says destroyed on its date and shows no size and no 'encrypted'": a record with one live and one destroyed asset; the destroyed row has the date words, no "65 KB", no "encrypted"; the live row unchanged.
- "a destroyed file with no recorded date says destroyed": no `destroyedAt`.
- "the name of a destroyed file is shown through UserText": a name with markup is shown as text.
Files: `packages/ui/src/screens/SourceDetail.tsx` (row, about 15 lines), its test (about 50 lines). About 1 hour.

Part B (library and service):
- `repo/sources.unlist.test.ts`: hides a destroyed asset (field set, audit event with op and txn, before/after recorded); refuses a live asset, a missing asset, a locked project, a read-only library (nothing written, nothing on disk changed); a crash between marker and commit rolls back (R26 harness); undo clears the field; backup discard, restore count and export omitted count still see the hidden destroyed asset.
- core schema test: the field parses; absent is fine.
- service route test: 200 with the record; 409 for a live file; 423/locked as other routes.
Files: `packages/core/src/model/asset.ts`, `packages/library/src/repo/sources.ts` (or a new small file), `packages/library/src/repo/repo.ts` export, `apps/library-service/src/routes/sources.ts`, `packages/ui/src/api/library.ts`, `packages/ui/src/test/service.ts`, `packages/ui/src/screens/AuditLog.tsx` (PLAIN_OPS). About 150 lines code, 250 lines tests; 4-5 hours.

Part C (screen):
- "a right click on a destroyed row opens a menu with Remove from list; on a live row it does nothing new"
- "the More button and Shift+F10 / the context-menu key on a destroyed row open the same menu; Escape closes it and gives focus back"
- "choosing it sends the request once, the row leaves, the not-listed line appears; List again brings it back"
- "read-only: the item is disabled; a refusal reads the record again and says why"
Files: SourceDetail.tsx (about 90 lines; or a small `FileRowMenu` component), a CSS file with tokens only, tests (about 150 lines). About 3 hours.

Total about 300 lines of code and 450 of tests, 8-9 hours of agent work. It splits: A ships alone first (lighter process, closes the misleading size at once); B and C follow together under the full process.

## H. Questions

For the coordinator:
- a. Keyboard way: (i) keys only, (ii) visible "More" button only, (iii) both. Recommend (iii): the button is found by Tab and screen readers; the keys cost nothing more.
- b. Field name and shape: `unlisted: { at, by }` on the asset (a) vs a list of hidden ids on the source. Recommend on the asset: one record, one `tx.record`, like relink.
- c. Ship A now, B and C later as one full-process task. Recommend yes.
- d. Should the web view's own right-click menu be switched off app-wide? Recommend not in this task (it is a separate change to the shell); only the destroyed row prevents it.

FOR THE OWNER (plain words):
1. What should the line of a destroyed file say? (A) "destroyed on 7 Dec 2026" (B) "destroyed 7 Dec 2026" (C) "file destroyed on 7 Dec 2026". Recommend A.
2. When you remove a destroyed file's line, should you be able to bring it back? (A) Yes: a short line under the list says how many are not listed, with a button to list them again; no question is asked when you remove. (B) No: the app asks you to confirm before removing, and the file stays named on its destruction certificate. Recommend A.
3. Should removing the line count on every computer that opens this library, and be written in the project's audit log? (A) Yes, it is kept with the library and logged. (B) No, only on this computer, not logged. Recommend A.
4. The menu item's words: (A) "Remove from list" (B) "Hide from this list" (C) "Remove this line". Recommend A.
