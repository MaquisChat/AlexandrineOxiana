# Files that arrive late: one joined list

> Written 25 December 2026 UTC (R1169). Six readers looked, six others tried to refute them; nothing was run. The colleagues' own findings, named by letters in brackets, stayed in the session's folder and are gone. FR-1065 to FR-1070 name the groups in the fault list.

Code: commit bf87010e in `the repository`. Read only, nothing was run. 25 December 2026 UTC.

Six colleagues searched, six others checked them. Of 163 findings 161 stand and 2 are refuted. The checkers found 47 more. Joined by cause they are 41 faults. None is in the list of faults unless the entry says so (compared up to FR-1042). The highlights of a source (FR-1005) are left out; they are being repaired.

**How to read it**
- Paths begin at `packages/library/src/`, unless they begin with `service/` (apps/library-service/src/), `ui/` (packages/ui/src/), `core/` (packages/core/src/), `shared/` (packages/shared/src/), `extension/` (apps/browser-extension/src/) or `shell/` (apps/desktop/src-tauri/src/).
- Computer 1 did the newer work. Computer 2 opens the library before all of it has arrived.
- "Read by me": I followed the code too. "Read by two": the finder and the checker did. "Inferred" names the step that stands in no code, mostly what a sync program does.
- Normal = ordinary use of a synced folder on two computers. Unlucky = needs a bad moment. Disk = needs a fault of a disk.
- Letters in brackets are the colleagues' numbers: A project files, B sources, C imports, D opening, E audit, F screens; X = added by the checker. All of them stand in `my-findings-all.json` beside this file, in this order.

## In short

1. Three causes explain most of it. (a) The app reads a project once, at the opening, and later writes it back whole from memory: 1, 2, 4, 5. (b) A file that is not there counts as an empty one, and the next entry writes a new file with that entry alone: 2, 3, 6, 7, 10, 12. (c) A thing that is not there counts as removed, and that is written down for good: 11, 13, 14, 16, 17, 18.
2. A file that is there but cannot be read is refused nearly everywhere. The faults need a missing or an older file.
3. Fault 5 needs no act of a person at all: the app adds to the log by itself.
4. First repair: one look at the disk at the start of every change (group 1). It covers 1, 5 (b), most of 4 and part of 3.
5. That look does not help when a change is made before the newer files arrive. For this a closing note is needed (end of group 1). It needs a design.
6. A ruling is needed for 5 (a), 14 (ii), 30 and a detail of 12. The owner's words are needed for 9, 11 (b), 13 (the certificate), 25 (c), 28 (b), 31, 32 (a) and 40 (c).

## What makes them likely

- **The app writes by itself.** It adds an entry to the project's log at every unlock (repo/projects.ts:312-320), for the daily backup (export/backup.ts:1406) and after a reconnect (reconnect.ts:860-863). It links consent forms at the opening (consent-docs.ts:190-206). It runs scheduled profile checks (service/due-core.ts:30). The backup is tried at the opening, at an unlock and every hour (service/state.ts:1405-1408, 2937-2939, 3266-3316).
- **In a cloud folder that the app knows, the daily backup is refused, and the refusal is itself an entry in every project's log, once a day** (export/backup.ts:1302, repo/repo.ts:1159-1161, repo/mutate.ts:481-490). So 5 is normal there too. No colleague had this; read by me.
- The app knows only these places (location.ts:73-107): on a Mac iCloud Drive's own folder and `~/Library/CloudStorage`; `~/Dropbox`; OneDrive; `X:\My Drive`. It does not know the Mac's Desktop and Documents kept in iCloud, iCloud Drive on Windows, Syncthing, Nextcloud, a mirrored Google Drive folder or a Dropbox folder elsewhere. There backups run, so 14 and 20 can happen, and rules that forbid a cloud folder do not take hold.
- Inferred for all: the order in which files arrive, and that a sync program sends the file written last as the newest, often without a conflict copy. General knowledge, not tried: on a Mac before macOS 14 a file that iCloud has taken off the disk is called `.name.icloud`; for the app it is then missing, however old it is.

## The faults that stand

### 1. A newer project record that arrives while the library is open is overwritten
Loss of data. Normal. Medium. No word. Read by me. [A1 B2 B3 B10 D3 E1 F1]
- **Order:** Computer 1 adds people, consents, collections or settings and closes. Computer 2 opens with the older `project.json`; then the newer one arrives. The next change on computer 2 writes its old record plus one change over it. In an encrypted project the same happens to `manifest.json`, its only list of sources.
- **Lost:** all that computer 1 had added. A withdrawn consent counts as given again. In an encrypted project the new sources leave the list. Only the change log, a backup or the sync service's old versions still have it, by hand.
- **Without an act:** the link of a consent form at the opening writes the whole record too (consent-docs.ts:190-206, repo/repo.ts:899-906).
- **Where:** read once: repo/state.ts:738-766, 769-794. Written whole from memory: repo/projects.ts:760-817, repo/sources.ts:330-341 (called 396-402, 943). No comparison before the write: repo/mutate.ts:301-322, repo/txn.ts:207-218. Only library.json is watched: fs/library-folder-watch.ts:118.
- **Repair:** one look at the start of each change, inside the queue and before the rules are asked (repo/mutate.ts:564 and 519, repo/repo.ts:957-960, repo/projects.ts:312-320). Are size, time and file number of project.json, manifest.json and the last piece of the log those of the last reading or writing? If not: load the project again and test the log against this computer's record, both as repo/pending-writes.ts:320-329 does today, and let the index look again. If the test fails, hold the project (the state exists: repo/repo.ts:881-882). The link at the opening: only for a form this computer stored; the log names the computer.
- **Test:** repo/repo.test.ts, `repoFor()`: lay a project.json with one more collection under the open library, create a tag, expect both. The same with manifest.json of an encrypted project and a new source. For the form: repo/fieldwork.test.ts.

### 2. Details of participants and sessions are dropped (encrypted projects)
Loss of data. Normal. Medium; (a) alone small. No word. Read by me. [A6 B9 D8 E7 F4 EX1]
- **Order:** (a) The newer `fieldwork.json.enc` is here, the newer project.json is not. The next change of any project data, even a new tag, writes the sealed file anew for the people the older record names. (b) The sealed file has not arrived. That counts as "no details", and the next detail typed writes a file with this one alone. (c) An older sealed file is written back as the newest by every such change.
- **Lost:** the participants' details, places and notes of sessions, reasons of withdrawals.
- **Where:** repo/projects.ts:746-753, 760-775, 782-806; repo/fieldwork.ts:34-41, 68-82, 164-170, 219-232, 263-280, 325-344, 383-399, 437-445. Shown as none: ui/screens/Fieldwork.tsx:201, 326.
- **Repair:** (a) keep every entry whose id the record does not name; a deletion names the id it takes out. The look of fault 1 does not catch this case. (b) A mark in project.json once the file exists; missing is then "cannot be read" and refused, as a damaged file is today (repo/projects.ts:747-753). (c) Best the mark of (b) is the file's checksum: an older file is then seen and refused too. The look of fault 1 does not see it, because this file is read anew in each change (repo/projects.ts:747-753).
- **Test:** repo/fieldwork.test.ts: two participants with details, put the older project.json back, open, create a tag, expect both details. Second: remove the sealed file, change one participant, expect a refusal.

### 3. An encrypted project whose list of sources has not arrived has "no sources", and the next one writes a list of one
Loss of data. Normal. Medium. No word. Read by me. [A4 B3 C1 D7 E2 F2]
- **Order:** `manifest.json` is not here at the opening. The next new source writes a list that holds only this source. With an older list the same happens at an added or made file, a changed type or year, a deletion and a destruction.
- **Lost:** the other sources leave the project. Their folders stay, but nothing opens them (service/routes/sources.ts:175-179), a destruction passes them by (retention.ts:193) and a withdrawal does not reach them.
- **Where:** repo/state.ts:762, 769-775; repo/sources.ts:330-341, 396-402, 943. Every encrypted project gets the file when it is made (repo/projects.ts:165-166), so missing never means "none". Only a restore builds the list from the folders (repo/restore.ts:579-592, 806-822).
- **Repair:** at the unlock compare `Sources/` with the list. Read each folder that is not in it and add it, except those the change log names as deleted. Never write a list shorter than that.
- **Test:** repo/repo.test.ts, encrypted project: two sources, remove the file, open, unlock, add a third, expect three.

### 4. A computer that slept goes on writing from its old memory
Loss of data. Normal. Medium. No word. Read by me. [B1]
- **Order:** Computer 2 sleeps with the library open. After two minutes its lock counts as given up. Computer 1 opens, works and closes. Computer 2 wakes, finds no lock and writes its own again. It goes on with the data from before the sleep. The hourly pass writes without anybody's act.
- **Lost:** as in 1 and 5.
- **Where:** lock.ts:224-239 (asks how long ago only after an error, 236-237); library.ts:397-408; repo/state.ts:542-546; repo/mutate.ts:558-564; service/state.ts:2471-2486, 2553-2686 (acts only on a folder that was gone), 3265-3316.
- **Repair:** more than two minutes between two beats means that the lock was given up. Open the library again quietly and in full, as after a returned folder (service/state.ts:2615), before any change or automatic pass. Do not report a lost lock: the banner would say "locked by another device" after every sleep (ui/components/StatusBanner.tsx:261).
- **Test:** library.test.ts beside line 372, `mkDeps()`, `depsB()`, `lockUntouchedFor()`: the second computer opens, writes and closes; then a beat; the next change is made on the new data.

### 5. The audit log is begun anew, split or broken when it comes late
A lasting untrue record. Normal. Medium for (a) and (b). No word. The code read by me, the effects by two. [A2 BX1 BX2 D5 D15 E3 E10 E13]
- **Order:** (a) The project is here, its log is not, or only an older part. The opening itself writes a new first entry that says the log was changed. The real log arrives beside it. (b) The newer log arrives while the project is open. The next entry is sealed to the end the app remembers. (c) Both computers write entry 101. One of the two files becomes a conflict copy that nothing reads.
- **Lost:** the chain is broken for good; nothing in the app mends it. From then on backups that hold destroyed data are not removed (retention.ts:719-737, 905-907, 1174-1201), restores are refused (restore-record.ts:131-138, repo/restore.ts:527-537), the approval for picture comments is refused (repo/governance-edit.ts:66, 182), interrupted changes cannot be judged (repo/txn.ts:951-973) and exports say "not intact" (export/project-export.ts:519-543). The screen says that the log was changed outside the app, which is untrue (ui/components/StatusBanner.tsx:100-104, ui/screens/AuditLog.tsx:37).
- **Where:** (a) repo/audit-store.ts:105-115, 129-148, 186-198, 257-282; repo/repo.ts:821-845. The library's own log: repo/library-audit.ts:38-61, 157-179 (163: an empty log without a record here is silent). (b) repo/audit-store.ts:210-240, repo/io.ts:155-200, repo/mutate.ts:608-630. (c) repo/audit-store.ts:18.
- **Repair:** (a) A log that is empty, or shorter than this computer's record, beside a project.json: write nothing, keep the record, hold the project (repo/repo.ts:815-820). If it is still so at an opening a day later, do as today, so that a log that is really lost does not close the project for good. This changes R12, R82 and R154 (a): a ruling. On a computer that has no record of this log an older log cannot be noticed at all (repo/audit-store.ts:267-272); only the closing note shows it. (b) The look of fault 1: a longer log that holds our last entry is loaded and we go on; else hold. (c) The closing note (group 1).
- **Words:** the refusal exists (shared/api/interrupted-changes.ts:180-181). Truer sentences for the banner are the owner's.
- **Test:** repo/anchor-missing.test.ts, `setup()`, `segments()`, `open()`: move `audit/` away, open, expect no new `0001.jsonl`; put it back, expect a whole chain. Second: lay two valid entries under the open project, lock and unlock, expect a whole chain.

### 6. Names and codes: second codes, a new list, real names in folder names
Loss of data, and readable though it must not be. Normal. Medium. No word. The list and the sources read by me, the exports by two. [A5 A16 B8 C2 D9 E8 F3 BX9 EX2 EX3]
- **Order:** (a) `keys/pseudonyms.json.enc` has not arrived. Nobody has a code. A known person gets a second one, and the new list holds only the new names. (b) A newer list beside an older project.json: the new source gets the person's code but no link to the person, so a later withdrawal never reaches it. (c) Both computers give the next free code to two different people, which breaks R117.
- **Lost:** the list of names and codes. A withdrawn person under a second code is not noticed (repo/withdrawn.ts:35-52). Names stand in folder names and exports.
- **Where:** repo/pseudonyms.ts:18-29, 109-116, 146-179; repo/sources.ts:603-626, 702, 725; repo/fieldwork.ts:34-37, 174-180, 408-415, 530; export/project-export.ts:473-484; export/refman-export.ts:392-400, 466-473; export/bibliography.ts:113-122, 150-158. Only where the rules put codes for names (core/governance/engine.ts:243).
- **Repair:** (a) an empty sealed list, or a mark in project.json, when the project is made; missing is then "cannot be read", which is refused today (service/errors.ts:190). (b) A code that belongs to nobody in the record: refuse the new source. (c) Count the codes that the change log names too. To notice a double code afterwards needs a sentence.
- **Test:** repo/pseudonyms.test.ts, `makeProject(kit, PSEUDO_GOV, true)`, `addSource`: remove the list, open, add a source of a known person, expect a refusal and no second code.

### 7. Six more lists are taken for empty and written with one entry
Loss of data. Normal to unlucky. Small each, medium together. No word: each has a refusal for a list that cannot be read. Main lines read by me.
- **Library-wide tags** (`tags.json`, in no backup) [A13 B11 C12 D24 E19 F7]: repo/collections.ts:217-229, 296-304, 330-346. Seen by: the library's change log (340), or a source with an unknown tag. Test: repo/workspace-tags.test.ts.
- **Scheduled profile checks** [A15 BX8 C11 EX4 F6]: repo/schedules.ts:167-187, 343-364. Seen by: the entry `schedule.set`. In part FR-820 (3). Test: repo/schedules.test.ts, `fileOf()`.
- **Names of the approval documents** (encrypted) [A9 B14 D25 EX5]: protocol-docs.ts:68-82, 174-186. Seen by: files `doc-*.enc`, the entry `protocol.document`. The sentence there says "damaged", which is not quite true. Test: repo/fieldwork.test.ts, beside 626.
- **Zotero items deleted here** [A12 B19 C3 D10 E21]: repo/tombstones.ts:55-58, 104-107, 128-143; import/bulk/run.ts:284-286, 666-671, 939-945, 1486-1490. Deleted sources come back (against R73, R74), and a new list forgets the old ones. Seen by: removals in the log. Test: import/bulk/zotero-gone.test.ts.
- **Register of a watched folder** [C13 EX10]: repo/watch-register.ts:199-222, 369-402; import/watch.ts:1083-1117, 2064-2094. Files of deleted sources come in again (against R217 b). Only for a folder that is watched on both computers. Seen by: the entry written at 400. Test: repo/watch-register.test.ts.
- **Record of a captured profile** [C6 BX12 EX9]: capture/profile-capture.ts:351-357, 590-597, 664-703, 709-743, 846-894; runs by itself (service/due-core.ts:30). Deleted posts come back, vanished posts are not noticed, a second collection is made, and the report still says that the whole profile was listed. Seen by: the profile's source is here, and the log has `capture.profile` (924). Test: capture/profile-capture.test.ts.
- **Repair:** one shared rule: the file is missing, but something shows that it was there, so it "cannot be read".

### 8. In OneDrive the lock never reaches the other computer
Loss of data. Normal in OneDrive. Small. No word. The code read by me. Inferred: OneDrive does not take a file called `.lock` (its public list of names; not tried). [BX3 DX1 FX2]
- **Order:** both computers open the library, neither sees a lock, both write. Then 1 and 5 are the rule. SPEC.md:240 promises the opposite.
- **Where:** lock.ts:18, 33-39, 119-123, 143-170, 224-239; library.ts:366-397.
- **Repair:** try it once on a real OneDrive. Then write and read a second file with an ordinary name beside it, and add that name to the lists in move.ts:61 and 1800.
- **Test:** lock.test.ts, `plantLock()`: a live foreign lock only under the second name, expect a refusal.

### 9. A computer that works without a connection counts as gone after two minutes
Loss of data. Normal. Medium. **Needs words.** Read by me. Inferred: what the sync makes of two versions. [DX2]
- **Order:** Computer 1 works without a connection, the library open. Computer 2 sees a lock older than two minutes, takes it over without a word and writes. Later there are two versions of every changed file.
- **Where:** lock.ts:57-61, 106, 145-155, 156-181; library.ts:374-397. R21 and lock.ts:191-197 accept only "a brief window".
- **Repair:** ask before a lock that was never given back is taken over: whose it is and when it last showed life.
- **Test:** library.test.ts, `depsB()`: a foreign lock ten minutes old that was not given back, expect a question and no write.

### 10. Files that grow line by line are begun anew
Loss of data. Normal to unlucky. Medium. No word. Main lines read by me. Inferred: the sync keeps one of the two files. [A14 AX2 AX10 B15 BX8 C10 C18 CX4 D23 E18]
- **Order:** the file has not arrived; the next line makes it (repo/io.ts:163-176). There are then two files of one name.
- **Which:** the month's change log (repo/changelog-store.ts:13-42, repo/mutate.ts:349-355, 608, repo/collections.ts:340), the only way back by hand for 1 to 7 and the ground of the later sync (SPEC.md:88); typed reasons of an encrypted project (repo/mutate.ts:620-627, repo/audit-reasons.ts:104-130, 173); the review queue (repo/review.ts:350-373, 479-497, 593-606), where entries of a removed source stay open; the find list (find/queue-store.ts:464-501, 638-704); jobs with paused downloads and transcriptions (job-journal.ts:324-327, 387-394, lists/run-journal.ts:262-276).
- **Repair:** change log and reasons: one file per computer and month. The index reads every such file already (index/changes.ts:137-143, 216-219); repo/incomplete-lines.ts:50 must learn the name. The other three: the log shows that the list was there, so missing "cannot be read" (the refusal exists: find/queue-store.ts:487-492).
- **Test:** repo/io-append.test.ts; repo/audit-reasons.test.ts; review-resolution.test.ts; find/queue-store.test.ts.

### 11. A withdrawn consent does not reach a source that arrives later
A lasting untrue record. Normal. Small. No word, except (b). Read by me. [A8 A22 B5 CX2 D37 E20]
- **Order:** (a) A consent is withdrawn on computer 2 while a source of that person has not arrived. The known sources are put up for review. The late one never is, and the number in the log is too small.
- **Where:** repo/state.ts:782-793; repo/fieldwork.ts:408-415, 424-466; repo/withdrawn.ts:35-52, called from repo/sources.ts:725, 869, repo/fieldwork.ts:151, 289, repo/import-ops.ts:82; ui/screens/Fieldwork.tsx:736.
- **Repair:** at each opening and unlock put up every source linked to a withdrawn consent that has no entry for it, open or decided. The words exist.
- **Same cause:** (b) A participant, session, tag or collection is deleted although a late source points to it (repo/fieldwork.ts:473-503, 510-569, repo/collections.ts:164-167, 196-201, 439-442). Refuse while `Sources/` holds folders without a record; this needs a sentence. (c) Undoing an import deletes a collection or tag that a late source uses (import/bulk/undo.ts:218-256; only an unreadable source is guarded, 226-230). Keep it.
- **Test:** repo/fieldwork.test.ts, `sourceBy()`, `pendingReviewFor()`: move the source away, withdraw, put it back, open, expect an entry.

### 12. The library's typed reasons are cut away
Loss of data. Normal to unlucky; such reasons are rare. Small. No word. Read by me. [A19 BX5 D17 E11]
- **Order:** the library's own log has not arrived or is older. The opening cuts every sealed reason that this log does not name.
- **Lost:** what the researcher typed. It stands nowhere else and in no backup.
- **Where:** repo/library-audit.ts:98-121 (113), 157-167; it cuts even when 164 has just found the log too short. Written only by repo/repo.ts:2086-2116.
- **Repair:** never cut a whole line. A line without its entry is not shown anyway (repo/repo.ts:2036-2052). Changes a detail of R362 (b).
- **Test:** repo/library-audit.test.ts; repo/audit-reasons.test.ts near 478.

### 13. A raw file that has not arrived is certified as overwritten
Readable though it must not be. Normal to unlucky; a person starts it. Small. Read by me. In part FR-1009. [A7 B6 D1 E4]
- **Order:** raw data is destroyed on computer 2. One file has not arrived. There is nothing to overwrite, but it is marked as destroyed and stands on the certificate. It arrives and stays readable.
- **New against FR-1009:** it is never due again, "Check library" passes it by, a second destruction is refused, and later backups pack it without naming it.
- **Where:** repo/destroy.ts:178-197 (180-181), 219-240; retention.ts:177-178, 185, 419-509 (433); reconnect.ts:469, 706; export/backup.ts:809-824, 850-857.
- **Repair:** refuse before anything changes, or leave this file due. Later passes overwrite a file that lies in the place of a destroyed one.
- **Word:** none for the refusal; a line on the certificate is the owner's.
- **Test:** retention.test.ts, `rawSource()`: move the file away, `destroyRaw`, put it back, expect it to be due.

### 14. A destruction misses backups that are not here, or settles them as gone
Readable though it must not be. Normal to unlucky; needs a place where backups run. Medium. No word. Read by me. [A10 AX3 B7 B12 BX4 D2 D11 D13 D27 E5 E6 E12 E16 E17]
- (i) A listed backup that is not here is left out. The certificate says that no backup holds the files: export/backup.ts:745-757, 772-793; retention.ts:453-458, 561-565, 571; shared/api/destruction.ts:86.
- (ii) One on the destruction's list is recorded as no longer present and never looked for again, even by a pass that only looks: retention.ts:890-907, 951, 996, 1197-1201; destruction-record.ts:118-120, 163.
- (iii) One that could not be read is forgotten after one failed look: export/backup.ts:411-414.
- (iv) The list is made anew from what has arrived and never compared with the folder again: export/backup.ts:379-404, 657-679. Sealed backups of a project that is no longer here lose their key: 641-649, 723.
- (v) A backup holds the files of a source that arrived after the opening but does not name them: export/backup.ts:809-824, 850-857, 873.
- (vi) The pruning records the removal of files that were not there: export/backup.ts:1515-1538.
- **Repair:** count every entry of the list, here or not. Look for "gone" names again at each pass and remove them by checksum. Compare list and folder when the list is loaded; pruning leaves unknown files alone (R174 c). Take the ids from the packed records. (i) and (ii) only together. (ii) changes R147; export/retention-r147.test.ts:764 holds today's way.
- **Test:** export/retention-r147.test.ts, `stuck()`; export/backup-manifest-d15.test.ts, `held()`; export/backup-r138.test.ts for (v).

### 15. Sources that arrive after the index was built are missing from list and search for good
A lasting untrue record. Normal; projects without encryption. Small. No word. Read by me. [B22 CX1 D16]
- **Order:** the change log arrives first, the sources later. The index is built from what is here and stamped with the log's last line. When the folders arrive no line is new, so the index counts as current. "Rebuild library from folder" or a new line from another computer mends it.
- **Where:** index/rebuild.ts:613, 674-699, 719, 731-744; index/changes.ts:287-296; index/load.ts:80-145. The list reads only the index: service/routes/sources.ts:205-206. The file travels with the library: index/db.ts:23, 198.
- **Repair:** at the opening compare the known sources with the rows; if one is missing, build again. The comparison exists: import/bulk/dedupe.ts:84-96, capture/link-capture.ts:302-312.
- **Test:** index/fr913-fr916-stamps.test.ts, `openAsTheApp()`, `removeIndexFile()`, `listed()`: move a folder away, build, put it back, open, expect it in the list.

### 16. The same thing is stored twice, because the first has not arrived
A lasting untrue record. Normal. Medium. No word. Read by two, main lines by me. [C4 C20]
- **Order:** a source has not arrived. The same file, post, reference or Zotero item comes in on computer 2 and finds no match. With Zotero the second source takes over the item.
- **Where:** repo/state.ts:776-793; repo/sources.ts:784-786; import/attach.ts:281-292, 363, 379; import/watch.ts:1144-1160, 2079-2098; capture/link-capture.ts:273-300; import/bulk/dedupe.ts:93-97, 112-114, 178-208; import/bulk/run.ts:1467-1492, 2975-2981 (2537-2549: one citation key is given twice); capture/profile-capture.ts:791-800, 909-920; find/runner.ts:1395-1409, 1556-1625, 2941-2972.
- **Repair:** look for new source folders once at the start of an import or capture, and one shared question to the change log: was it removed here? (written at repo/sources.ts:944-946).
- **Test:** import/attach.test.ts, `project()`, `put()`: move a source away, drop the same file, put the source back, expect no second one.

### 17. Find writes "The record was removed from the library." for a source that has only not arrived
A lasting untrue record. Normal. Small. No word. Read by me. [C7 CX3 C24 D31]
- **Order:** an entry with its record still waits for a free copy. Computer 2 opens without the source. The pass that starts by itself ends the entry; links already found are dropped; "Try again" is refused.
- **Where:** find/runner.ts:2178-2187, 2305, 2322, 2395; started 2926-2930; never judged again 193, 354-358, 2578-2585; shared/api/find.ts:142; ui/components/FindEntryRow.tsx:197, 365-394.
- **Same cause, smaller:** a watched file is shown as removed here, with the advice to add it by hand (import/watch.ts:228, 1192-1235, 2064-2069). A waiting transcription ends as cancelled (service/transcription-list.ts:340-350, lists/transcription-list.ts:182-204).
- **Repair:** only when the change log records the removal; else the entry waits.
- **Test:** find/runner.linked-missing.test.ts.

### 18. Imports whose folder, record or journal has not arrived
A lasting untrue record. (a) and (f) normal, the rest unlucky. Medium. Mostly no word. (a), (b), (c), (f) read by me. [B20 BX11 C5 C9 C14 C15 C16 C17 C21 EX7 EX8]
- (a) The next Zotero run takes known items for new, does not tell that they were deleted in Zotero, and moves its version on: import/bulk/run.ts:2956-2985, import/bulk/batch.ts:252-266, 316-319, import/zotero-web.ts:1077-1094, 1515-1534, import/zotero-sync.ts:429-446.
- (b) An undo without the journal leaves what was merged into other sources and says "undone" for good: import/bulk/undo.ts:126-139, 193-215, 328. The profile's list of known posts is not cleaned, so these posts never come in again: 289-315.
- (c) "Merge" and "Skip" leave no line for a later undo: import/bulk/review.ts:150-152, 213-216.
- (d) "Resume" and "Cancel" lose merges, counts and report: import/bulk/run.ts:3170-3186, 3275-3292.
- (e) An undone import whose record is missing counts as standing: import/bulk/batch.ts:482-496, import/bulk/undo.ts:133-152.
- (f) Two computers give two imports one number, and one is pushed aside (inferred): import/bulk/run.ts:3035-3053, capture/profile-capture.ts:604-607, 664.
- **Repair:** a record that counts items without a journal, or names created sources that are neither here nor recorded as removed: refuse and change nothing. (f) A short id in the folder's name.
- **Test:** import/bulk/zotero-gone.test.ts for (a), (e); import/bulk/bulk.test.ts for (b), (c); import/bulk/cancel-saved.test.ts for (d).

### 19. A Zotero attachment that was not there at the first import never comes in
A lasting untrue record. Normal. Small. No word. Read by two, import/bulk/run.ts:1469-1478 by me. [C8]
- **Order:** the item comes in from Zotero's folder while its file is on the way, with a note that the file was missing. The next run finds the item unchanged and passes it by.
- **Where:** import/refman.ts:349-390; import/zotero-local.ts:537-615; import/bulk/run.ts:1469-1478, 1717-1727, 1873-1877, 2648-2670. R66 (2) speaks only of the first import.
- **Repair:** an item is not unchanged when its newest line notes a file that is there now.
- **Test:** import/zotero-local.test.ts.

### 20. A backup of a half-arrived project counts as whole and pushes out the whole ones
Loss of data. Unlucky; needs a place where backups run. Small. No word. Read by me. [AX4 B4 D4 E9 F8 FX3]
- **Order:** backups run by themselves. The project is here only in part. The backup packs what is here, names what the records name, and counts. After ten of them the older, whole ones are removed.
- **Where:** export/backup.ts:809-824, 850-857, 1350-1361, 1427-1432, 1459-1468, 1504-1553, 1954-1969; at a destruction: retention.ts:915-943. A second try whose files changed again is kept without a lasting word and prunes too: export/backup.ts:1325-1333, 1459-1461.
- **Repair:** compare the stored files the records name with the packed ones. Leave missing ids out of the entry and remove no backup in that run. To tell the person needs a word.
- **Test:** export/backup.test.ts, `backupsDir()`: keep 1, a whole backup, move an original away, back up again, expect the first to be there.

### 21. A change finished on one computer is undone on the other
Loss of data. Unlucky. Medium. No word. Read by me. Inferred: the order of arrival, and that `.tmp` is carried. [A17 A18 AX1 B17 BX6 D14 D21 D22 D28 DX5 E15 FX1]
- **Order:** (a) A change is noted in `.tmp/txn-<id>.json` until it is finished. The note arrives, the log's last line does not. Computer 2 takes the change for cut off, puts the old files back and shortens the logs. The banner says "undone".
- **Where:** the note names no computer: repo/txn.ts:114-127; judged 931-979, 993-1030; undone 598-689, 1178-1226, from repo/repo.ts:735.
- **Same cause:** (b) Half an undo counts as complete when a kept copy or a file has not arrived: repo/txn.ts:606, 631, 641, 688-689. (c) Kept copies that arrive before their note are swept: repo/repo.ts:605-628, repo/txn.ts:892-898, 1243-1246. (d) A project whose last renaming has not arrived (`Projects/.creating-*`) is swept: repo/repo.ts:616, repo/projects.ts:141-197. (e) A destroyed file still to be overwritten counts as done: repo/txn.ts:1051-1066, fs/shred.ts:361-367, repo/mutate.ts:668-676, destroy-jobs.ts:780-783.
- **Repair:** this computer's id in the note, the kept copies and the working folders. Another computer's are never undone or swept by themselves; they go into the list of interrupted changes that exists. A missing kept copy means not undone.
- **Test:** repo/txn-completion.test.ts, `crashed()`; repo/txn-temp-sweep.test.ts; repo/rollback-own-writes.test.ts, `seams.crashAt`.

### 22. An older rules file is taken for the rules in force, and raw data is destroyed too early
Loss of data. Unlucky, inferred; a person starts it. Medium. No word. Read by me. [AX5 BX10]
- **Order:** on computer 1 the date for raw data is moved to a later day. On computer 2 the older `governance.yaml` still lies there, although the log may already name the save. It says "due", and the person destroys.
- **Where:** repo/mutate.ts:442-447, 462-473; retention.ts:188-201; repo/destroy.ts:303-312; repo/repo.ts:1196-1205; service/routes/governance.ts:325-345. The entry of a save carries no checksum of the file, except for picture comments: repo/governance-edit.ts:343-357.
- **Repair:** the checksum before and after in each save's entry. A file with an earlier checksum is "rules that cannot be read": nothing is due.
- **Test:** retention.test.ts: save a later date, put the old file back, expect nothing due.

### 23. A finished backup is emptied or removed by the other computer
Loss of data. Unlucky. Small. No word. Read by two, the notes and the pruning by me. [A11 AX9 BX14 D12 D29 D34 E14 E25]
- **Order:** computer 1 has finished a backup. The note and the archive arrive, the log's line does not. Computer 2 takes the backup for cut off, overwrites the archive and removes it.
- **Where:** export/backup.ts:1101-1199 (1111-1121, 1157-1160, 1177-1197); the note holds between 1362 and 1432. On the computer that crashed, the archive and the working file can be one and the same, and both are emptied: 996-1005, 1085-1099, fs/shred.ts:82-99, 117-144.
- **Same file:** a cut-off pruning is recorded as done where no backups are (1201-1219). One failed reading of the notes counts as "nothing noted" and is written back (559-576, 592-606).
- **Repair:** the computer's id in the note; never overwrite an archive whose checksum is the noted one; only "not there" is empty.
- **Test:** export/backup.test.ts, `backupSeams.crashAt` after the commit, then open as another computer.

### 24. A lock that cannot be read is taken for no lock
Loss of data. Unlucky. Small. No word. Read by me. [BX7 D18]
- **Order:** the lock of a computer at work is half written or cannot be read for a moment. The other one writes its own over it and at once undoes and sweeps "interrupted" changes.
- **Where:** lock.ts:33-47, 119-123, 135-175, 228-234; then repo/repo.ts:605-623, 734-735, 765, worker-client.ts:1604-1616.
- **Repair:** ask again; a lock file written in the last two minutes counts as held, readable or not (the question exists: lock.ts:86-112). lock.test.ts:198 and 325 hold today's way.
- **Test:** lock.test.ts, `plantLock()`, `setAge()`: half a lock, one second old, expect a refusal and an untouched file.

### 25. The same id, or the same name, twice
Loss of data. Unlucky. Small. No word, except (c). (a) read by me. [A20 A23 A24 B16]
- (a) Two source folders with one id, such as a conflict copy (projects without encryption). The app reads the one the disk lists last, and writes to and deletes the other: repo/state.ts:775-793, repo/sources.ts:147-159, 269-281, 367-404, 942. Take the folder that its record names.
- (b) Two project folders with one id: the last by name is used, both logs can be added to: repo/state.ts:690-732 (704), repo/repo.ts:807-808, 821-845. Take the folder that project.json names; write nothing into the other.
- (c) Two projects of one name, made on two computers, are put into one folder by the sync (inferred): repo/projects.ts:134-140, 197. A short id in the folder's name; the owner's to say.
- **Test:** repo/stray-files.test.ts: copy a source's folder to "(conflict copy)", open, edit twice, open, expect the second title. repo/damaged-project.test.ts for (b).

### 26. A source's record is read before a long copy and written after it
Loss of data. Unlucky, inferred. Small. No word. Read by me. [AX6]
- **Order:** a large file is copied into a source for minutes. Meanwhile the source's newer record arrives. The old record plus the file is written over it.
- **Where:** repo/assets.ts:484-526 (read 486, copied 499, written 519-522), 177, 246, 285.
- **Repair:** read the record again after the copy and add the file to that one.
- **Test:** repo/repo.test.ts: replace source.json while the file is being copied, expect both changes.

### 27. The form of a session saves "no place, no notes" over texts it never showed
Loss of data. Unlucky. Small. No word. Read by me. [F9]
- **Order:** the sealed details are not here, or the project was just locked, so the fields are empty. The person corrects the date and saves. Place and notes are sent as "none" and deleted.
- **Where:** ui/screens/Fieldwork.tsx:47-54, 219-229, 398-403; service/routes/fieldwork.ts:62-76; repo/fieldwork.ts:273-278.
- **Repair:** send only what was changed, as `wip/r1166-screens` does now for "Edit details" (FR-997).
- **Test:** ui/screens/Fieldwork.test.tsx.

### 28. Sentences that advise the step which makes the loss final
Loss of data. Unlucky: a person must follow the advice. Small. No word, except (b). Read by me. [A26 F5 F10]
- (a) A rules file that just cannot be opened: "Remove it from the project's folder, then save the rules again." (repo/governance-edit.ts:94-96, 126-150, 276). Use the short sentence that exists (service/routes/governance.ts:150), except where a folder or a link lies there (R397 e, R421 b).
- (b) project.json has not arrived: "until the damaged folder is moved out" (repo/state.ts:166-176, ui/components/StatusBanner.tsx:229-230). Needs a true sentence.
- (c) A rules file that has not arrived is called missing, and the default rules are offered in its place (repo/governance-edit.ts:103-124, 272-303, service/routes/governance.ts:148, 205-207). Offer the last rules from the change log, where they stand in full (repo/governance-edit.ts:329).
- **Test:** service/server.test.ts, "FR-A18 round 2 (R397 e)".

### 29. Undoing a change deletes a month's change log or a review list that arrived meanwhile
Loss of data. Unlucky. Small. No word. Read by me. In part FR-746 (a). [E24]
- **Order:** a cut-off change had begun a new file of lines. The real file arrives in its place. The undo removes the whole file.
- **Where:** repo/io.ts:163-176, 250-253; repo/txn.ts:685-689, 1002.
- **Repair:** note where the added part ends and its checksum; take away only that.
- **Test:** repo/rollback-hand-put.test.ts.

### 30. A project is closed for good after an interrupted change
Nothing works any more in this project. Unlucky. Medium. No word. Read by me. In part FR-058, FR-164, FR-738. [A3 D30]
- **Order:** a change was cut off on computer 1; the person went on on computer 2. The app can no longer tell and touches nothing: no change is possible, no choice is offered. The same after a note that could not be read at one opening while work went on.
- **Where:** repo/txn.ts:932-937, 961-977, 1027-1028, 1205-1207; repo/repo.ts:736-746, 786, 814-816; repo/pending-writes.ts:79-93, 381-399; repo/mutate.ts:563; ui/components/StatusBanner.tsx:134-135.
- **Repair:** the whole log holds and the change's own number belongs to something else: it was surely not finished, so undo it. A note that cannot be read holds every project until it can. On purpose today (R131 b, e): a ruling.
- **Test:** repo/pending-writes.test.ts.

### 31. One file that cannot be read keeps the whole library closed
Nothing is lost. Normal with online-only files and no connection, else unlucky. Medium. **Needs a changed sentence.** Read by me. In part FR-803. [A25 E28]
- **Order:** one file of one project is half written, or only online while there is no connection. The opening stops at it, for every project.
- **Where:** a torn manifest.json (repo/state.ts:771-772), a source.json that cannot be read (778-785), a piece of a log (755, repo/audit-store.ts:134, repo/library-audit.ts:157). Not caught at repo/repo.ts:794, 802-805, service/state.ts:1040-1077.
- **Repair:** leave out this project alone, as for a damaged project.json.
- **Test:** repo/damaged-project.test.ts, `openAgain()`.

### 32. Moving a library
Loss of data. (a), (b) unlucky, (c) disk. Small. Word only for (a). Main lines read by me. [D19 D20 D26 EX6 F11 F13 FX4]
- (a) A half-arrived library is moved as if it were whole. The app says that all files were copied and verified and closes the old folder: move.ts:408-411, 940-946, 1012-1045, 1480; ui/screens/MoveLibrary.tsx:220. Refuse while a file that a record names is not here.
- (b) The mark that the library was moved has not arrived. Computer 2 works in the old folder and never looks again: library.ts:194-208, 314-317, 366-430. Look at each beat of the lock.
- (c) The new place vanishes just after the old copy was marked, and the app goes on in the old one: move.ts:390-404, 1406-1413, 1459-1482, service/routes/libraries.ts:418, 433-443. Look in the old folder for this move's mark; "cannot tell" counts as marked.
- **Test:** move.test.ts, `fixture()`; library.test.ts for (b); service/move-finish.test.ts for (c).

### 33. Late files of a deleted source lie there, readable and unseen
Readable though it must not be. Unlucky, inferred. Medium. No word. Read by me. [A21 AX8 B21 C18 D6]
- **Order:** a source is deleted before all its files have arrived. They come later into a folder without a record. The same for a file held for a check.
- **Where:** repo/sources.ts:935-950, repo/import-ops.ts:138-141, repo/state.ts:785-786, index/rebuild.ts:686-687, reconnect.ts:465-466, export/backup.ts:809-824; held files: repo/review.ts:361-365, 586-590, 808-822, 831-865.
- **Repair:** note the missing paths at the deletion and remove what turns up there. Remove held files whose entry is decided.
- **Test:** repo/repo.test.ts, `draft()`, `pdfFile()`; repo/review-held.test.ts.

### 34. A recovery code that was shown is recorded as never shown
A lasting untrue record. Unlucky. Small. No word. Read by me. [AX7 BX13 D33]
- **Order:** computer 1 issues a new code and shows it. On computer 2 the waiting key file has arrived, its removal has not. The opening puts it in place once more, records that nobody has seen the code and warns.
- **Where:** repo/projects.ts:525-537, 555-627; repo/repo.ts:859-863; ui/components/StatusBanner.tsx:171-172.
- **Repair:** if the key file in use already equals the waiting one, only remove the waiting one.
- **Test:** repo/recovery-code.test.ts, `encrypted()`, near 389.

### 35. Things settled for good because a part was not here
A lasting untrue record. Unlucky. Small. No word. Read by two; (a), (d), (e) also by me. [A28 A31 D32 D35 DX3 DX4 E26 E27]
- (a) A certificate has not arrived; the log says for ever that it is missing or was changed: retention.ts:637-663, 1163-1164, 1197-1211. Record "changed" only for a file that was read whole.
- (b) Two computers write a later record of the same number for one destruction; then the app removes no backup for it any more (inferred): retention.ts:1012, repo/destroy.ts:268-281. A random part in the name.
- (c) An old copy taken out of the sync on this computer alone is recorded as gone: retention.ts:1318-1324, 1411-1413, 1602-1639, 1739-1840. In a synced place this is "cannot tell" (R409 a, R429 c).
- (d) Kept notes about unrecorded acts are settled as "project missing" when the project's whole folder has not arrived: repo/attention.ts:577-632. A source that is not here counts as protected, and the log says so: 343-345, 419-441. Wait while the project or the source is named somewhere.
- (e) The list of warnings is set aside after one failed reading: repo/kept-warnings.ts:71-78, 122-174. Set aside only what is no list.
- **Test:** export/retention-r147.test.ts, repo/attention.test.ts near 485, repo/kept-warnings.test.ts near 186.

### 36. "Merge" in the review queue copies a damaged file, then deletes the item that knew the right checksum
Loss of data. Disk, or a half-arrived file; projects without encryption. Small. No word. Read by me. Beside FR-1011. [C19]
- **Order:** an item in the queue holds a file that is damaged or half here. "Merge" copies it into the other source and records the copy's own checksum. Then the item is deleted.
- **Where:** import/bulk/review.ts:193-206; repo/import-ops.ts:107-136 (the checksum is taken from the copy and not compared).
- **Repair:** compare it with the recorded one before the item is deleted.
- **Test:** import/bulk/bulk.test.ts, `decideReview`.

### 37. A new file takes the name of a recorded one that has not arrived
Loss of data. Theory: the same label twice in one source. Small. No word. Read by me. [A29 B18]
- **Order:** a source's record names a file that is not here. A second file with the same label gets this name, because it is free on the disk. Then the first one arrives.
- **Where:** repo/assets.ts:216-250, 486-499; repo/import-ops.ts:107-125.
- **Repair:** the names in the source's record count as taken.
- **Test:** repo/repo.test.ts, `addOriginalAsset`.

### 38. A last line that has arrived in part is cut off and called a crash
Loss of data. Unlucky to theory, inferred. Small. No word. Read by me. [A27 C25 E23]
- **Order:** the last line of a log or a list has arrived only in part. The opening, or the next entry in the list, cuts it off.
- **Where:** repo/incomplete-lines.ts:42-89; repo/repo.ts:791, 847-857; repo/watch-register.ts:341-367; find/queue-store.ts:742-766; job-journal.ts:391-392; ui/components/StatusBanner.tsx:136.
- **Repair:** do not cut while the log is behind this computer's record or its last entry is another computer's. Keep the cut bytes beside it.
- **Test:** repo/trim-hold.test.ts.

### 39. This computer's own settings after one failed reading
A lasting untrue record. Disk: these files are not synced. Small. No word. Read by two, find/settings.ts and app-settings.ts by me. [F12 F14 F15 F17 F18]
- (a) "Your library" and "Search sources": a save puts an almost empty file over the good one, and the promised copy is not kept: find/settings.ts:191-201, 221-246, 296-305, ui/screens/YourLibrary.tsx:191, 500-519, service/routes/your-library.ts:161, 177-178.
- (b) The researcher's name is left out of a certificate for good: app-settings.ts:143-151, 288-291, service/routes/governance.ts:330, retention.ts:481.
- (c) Services that are switched off are asked: service/state.ts:1950-1954, 2104. R290 (d) rules the defaults, but "said so", and nothing says so.
- (d) "Check everything I have" is off for the session: service/find-screen.ts:31-53.
- (e) Kept sign-ins are removed while the switch shows "on": shell/library_window.rs:1260-1275, 1971-1992. In part FR-552; R331 (h) chose the safe side.
- **Repair:** tell "not there" from "cannot be read"; then refuse or try later.
- **Test:** service/your-library-routes.test.ts, service/settings-files.test.ts, service/find-routes.test.ts.

### 40. The small rest
Mixed. Mostly unlucky, (d) normal. Small. Words only for (c) and (g). Read by two; (a) and (b) also by me. [A31 C22 C23 D37 F16]
- (a) An older library.json is written back at the first opening, only to note the place; after a split this brings the old number back: library.ts:407-417, move.ts:1493-1497. Nothing reads this note (library.ts:30, 240, 288): do not write it at an opening.
- (b) A split that is not finished opens for writing when this computer's list of old copies cannot be read: library.ts:321, old-copies.ts:272-289. "Cannot be read" must mean read-only.
- (c) A bulk import passes by a folder it cannot list and ends as "finished": import/bulk/scan.ts:267-278, 395-415, import/device.ts:188-203. Needs a sentence.
- (d) A companion file (.ris, .bib) that arrives after its PDF is called "not supported": import/watch.ts:2021-2027, 2144-2175. More a wish than a fault.
- (e) The same consent form is stored twice when a record cannot be read: consent-docs.ts:45-59.
- (f) A new library is made in a folder that is empty only because nothing has arrived: library.ts:223-232 (FR-707). Rows of old libraries' jobs: job-journal.ts:678-700. Neither was followed to the end.
- (g) "No files are missing.": now FR-1017.
- **Test:** (a) library.test.ts:198 holds today's way. (b) move.test.ts near 2031, with a list that cannot be read. (c) import/bulk/bulk.test.ts, with a folder that cannot be listed. (e) repo/fieldwork.test.ts near 538.

### 41. Only when a restore can be started: destroyed files come back
Readable though it must not be. Theory today: `restoreBackup` has no caller (export/backup.ts:2155). Medium. No word. Read by two. [A30 A31 B13 D36 D37 E22]
- **Order:** the log is older or not here, so the restore does not know what was destroyed and brings it back: restore-record.ts:106-153, 214-350, repo/restore.ts:505-683, repo/repo.ts:1851-1878. For a project that could not be loaded, only the rules inside the backup are asked: repo/restore.ts:278-300.
- **Repair:** before a screen offers a restore, with FR-1008, FR-1012 and FR-1042. The certificates in the project's folder count too.
- **Test:** export/retention-restore.test.ts.

## Refuted

- **The remembered port is lost after one failed reading** (F19, service/port-memory.ts:38-53, 81-87). The code is as described, but nothing is lost and nobody is stuck. The pairing page says that the port changed and shows the steps (ui/screens/ExtensionPairing.tsx:626-637); the extension takes the new port without a new pairing (extension/api.ts:69-70, 194-231). R171 accepts it.
- **The browser extension forgets a running profile capture after one unanswered question** (F20, extension/background.ts:242-262). Nobody could name an ordinary way in which the question fails while the capture lives on. The links can be noted again.

## Where colleagues disagreed, and what the code says

1. **Do daily backups run in a synced folder?** Refused in a cloud folder the app knows and on a network place (core/governance/engine.ts:294-302, 337-354, export/backup.ts:1291-1302); they run elsewhere (see "What makes them likely").
2. **Can the existing refusal be used without a new word?** Yes for a short or empty log. For a newer project.json nothing on the main screen would explain it: there load again, do not refuse.
3. **Does an ordinary second computer meet the watched folder's register?** Only after the person has chosen the folder there too (import/watch.ts:3191-3197, service/routes/watched-folders.ts:663-682, ui/screens/WatchedFolders.tsx:583-609). Then only files of deleted sources come in again; files the library still holds are recognised by their content (import/watch.ts:2079-2094).
4. **Which of two folders wins?** Of two source folders the last in the disk's own order (repo/state.ts:782-789); of two project folders the last by name (repo/state.ts:704).
5. **Does a backup notice missing files?** Only a missing record of a source that was known at the opening: the backup then fails and nothing is removed (export/backup.ts:850-857). A missing original or a source that never arrived is not noticed.
6. **Does an undo on the other computer remove new folders?** Usually not: the folder's own number differs there (repo/txn.ts:569-578). The records are still put back and the logs shortened.
7. **After a sleep, open again or report the lock as lost?** Open again quietly (fault 4).
8. **Is an empty log always said?** A project's is, the library's is not (repo/audit-store.ts:266, repo/library-audit.ts:163).
9. **Any error, or only "not there"?** For backups the list and the unresolved ones take any error for gone (export/backup.ts:412, 754, 782); the other places only "not there".
10. **How likely is it that default rules replace late ones?** Unlucky: everything is refused until a person saves, and the save asks for a reason (repo/governance-edit.ts:327).

## Followed and sound

- repo/io.ts:16-23, 42-68: only "not there" counts as nothing; every other error is passed on.
- repo/state.ts:153-189, 689-751: a damaged or missing project.json leaves this project out, untouched.
- repo/sources.ts:269-302, repo/assets.ts:177, 350, 386, 425: a source's record is read again in each change (but 26).
- repo/sources.ts:595-625: a new source's folder carries a short id.
- repo/mutate.ts:306-313, 442-491: rules that are missing or cannot be read refuse everything (but 22).
- repo/governance-edit.ts:284-292: a save is compared with what the person saw.
- repo/mutate.ts:324-347, repo/assets.ts:240, export/backup.ts:1085-1099: nothing is written over an existing file.
- repo/pseudonyms.ts:19-23, repo/projects.ts:747-753: a list of names or details that cannot be read refuses.
- repo/collections.ts:219-252: a tags file that cannot be read refuses.
- repo/tombstones.ts:59-81, import/bulk/run.ts:940-945: a record of deletions that cannot be read stops the import.
- repo/schedules.ts:167-181, protocol-docs.ts:70-82, repo/watch-register.ts:207-248, find/queue-store.ts:473-492: refuse when there but not readable.
- repo/destroy.ts:276-281, 303-321: never over an existing record; what is due is asked again inside the change.
- retention.ts:719-737, 905-907, 1174-1201: nothing is removed while the log does not hold (but a short log "holds").
- retention.ts:1281-1459, 1711-1745, old-copies.ts:82-149, 207-240: old copies, "cannot tell" is kept apart (but 35 c).
- restore-record.ts:122-294, repo/restore.ts:285-313, 527-554: a restore asks the log first (but 41).
- repo/attention.ts:585-587, 616-632: waits while a project folder cannot be identified; conflict copies are never acted on.
- repo/projects.ts:218-222, 438-510: keys are staged and checked before they are used (but 34).
- repo/txn.ts:476-702, 835-859: an undo never touches bytes that are not its own (but 21, 29).
- repo/pending-writes.ts:266-336: a choice loads the project again from the disk.
- repo/audit-store.ts:106-134, repo/repo.ts:1995-2052: pieces that cannot be read stop; reasons are shown only with their entry.
- repo/repo.ts:605-623: the sweep goes only by the app's own working names (but 21).
- library.ts:213-294, 399-430, 568-609, service/state.ts:2471-2686, fs/library-folder-watch.ts:48-85: a folder that is gone or comes back.
- registry.ts:32-215, device-notices.ts:43-77, import/approved-folders.ts:41-119, import/watch-choices.ts:76-156, import/zotero-sync-settings.ts:299-316: lists on this computer refuse instead of starting anew.
- location.ts:113-135, 201-227, library-place.ts:28-36, stored-copies.ts:32-51, lock-overwrites.ts:120-238.
- fs/atomic.ts, fs/shred.ts:347-430, destroy-jobs.ts:434-566: whole or not at all (but 23).
- export/backup.ts:379-404: a missing list of backups is made anew from the folder (R174 c; but 14 iv).
- export/backup.ts:1325-1347, 1383-1404, 1566-1613, 1669-1748, 1877-1893: the archive is checked before it counts.
- reconnect.ts:133-141, 191-323, 408-727, 1038-1103: online-only files are told apart and never read (but FR-1017; on Windows the app cannot tell them apart, 134).
- repo/linked-file.ts:26-51, move.ts:426-462, 1012-1055, 1742-1851: verification after the copy, both sides read again (but 32).
- export/project-export.ts:508-543, 621-676, export/refman-export.ts:545-604: an export says what it lacks.
- index/rebuild.ts:335-534, 792-803, index/changes.ts:53-62, 258-271: a rebuild replaces the index whole (but 15).
- job-journal.ts:313-318, 404-431, 542-559: lines that cannot be read are kept.
- worker-client.ts:609-612, 1499-1518, transcription-jobs.ts:101-106, import/proxies.ts:251-258, 306-310, 379-392.
- transcript-segments.ts:313-330, 407, transcript-store.ts:64-66, source-actions.ts:156-160, capture/page-text-backfill.ts:26-54, 103-137: nothing is written when the ground cannot be read.
- import/bulk/run.ts:1584-1610, 1764-1780, 3155-3164, import/bulk/undo.ts:226-230 (but 11 c), import/bulk/dedupe.ts:138-142.
- import/watch.ts:1094-1102, 1674-1703, 2001-2020, import/watch-local.ts:283-311: a file that is not downloaded is never read.
- import/zotero-web.ts:1330-1357, import/zotero-sync.ts:264-276, 462-503, import/zotero-local.ts:436-477, import/calibre.ts:205-228.
- capture/profile-capture.ts:676-679, 738-742, 872-877, capture/link-capture.ts:294-295: a lock is never "no match"; an implausible list marks nothing as gone.
- find/runner.ts:1632-1654, 2765-2806, find/fetch-file.ts:205-240.
- service: the routes for annotations, sources, Zotero, scheduled checks, capture, review and audit; auth.ts, server.ts, downloads.ts, profile-checks.ts.
- Command line (apps/cli/src: session.ts:58, 100-135, commands), media worker (tools.py, download.py, transcribe.py, jobs.py), shell/library_window.rs:974-1030, 1281-1311, 2009-2040.
- Screens: SavedSwitch, SourceDetail, Reader, TranscriptViewer, ZoteroSync, WatchedFolders 568-602, TagList, CollectionTree, ReviewQueue, FindAcquire 500-535, Capture 571-590, ImportWizard 217-242, LibraryChooser 205-225.

## Not looked at

- Nothing was run. No real sync program was tried: the order of arrival, the names of conflict copies, the joining of two folders, whether `.tmp` is carried and how a file taken off the disk shows are all inferred. The code knows no names of conflict copies (only repo/attention.ts) and no `.name.icloud` files.
- Not read: crypto/, the test helpers, and most tests (except where they hold today's way).
- Searched but not read: capture/page-fetch/, the pools for page text and strips, capture/snapshot.ts, capture/profile-snapshot.ts, and in find/ the files file-check, free-copy, people, where, search, elicit, reference, candidates. worker-client.ts outside 440-1050 and 1420-1720. repo/import-settings.ts after 60.
- Screens not read: AuditLog, ExtensionPairing, ToolsSetup, WatchedFolders 330-560, most of FindAcquire, Library, NewProject, the import steps, the reader, the closing windows, PastePage. In the shell: service.rs, grant.rs, closing.rs, quit.rs, connection.rs, helper_env.rs.
- Leads nobody followed: a network place that hangs over two minutes without counting as gone; the profile's archive.txt written again (capture/profile-capture.ts:703-714); a transcript edited from a half-arrived version; the standard rules used for a trial import when governance.yaml is missing (import/bulk/run.ts:655-659, 3334-3348).

## Groups for repair

Files in brackets are the shared ones. Test lines are in the entries.

I compared the files with the committed changes of the running branches by git (06:00 UTC). Nine branches have no commit yet (Zotero, Calibre, capture tools, private copies, destroy texts, refusal cause); those I know by name only.

**Start at once, side by side; no words.** Only 15 shares a file with a running branch.
- **Q, a quick batch:** 12 (repo/library-audit.ts), 15 (index/rebuild.ts, after `wip/fr1005-kept-highlights`: both change `isIndexStale`), 11 a and c (repo/fieldwork.ts, repo/withdrawn.ts, import/bulk/undo.ts), 20 (export/backup.ts), 27 (ui/screens/Fieldwork.tsx), 2 a (repo/projects.ts, one function). Small, grave, independent of each other.
- **G2, the lock:** 4, 24, 32 b, and 8 after one try on a real OneDrive (lock.ts, library.ts, service/state.ts, the lists in move.ts).

**First of the large ones.**
- **G1, look at the disk before writing:** 1, 3, 5 b; then 5 a when the ruling is there (repo/mutate.ts, repo/state.ts, repo/projects.ts, repo/sources.ts, repo/audit-store.ts, repo/repo.ts, repo/pending-writes.ts, consent-docs.ts). After `wip/fr1005-kept-highlights` is joined: both change repo/sources.ts.
  Next step, needs a design (my proposal): the closing note. When a library is closed it writes, per project, the end of the log, the checksums of project.json, manifest.json and the sealed lists, and the number of sources. The next opening compares. If something is behind, it says "not everything has arrived" and holds. This covers what a look before writing cannot: a change made before the files arrive (1, 5 c, 11, 13, 20). It needs a sentence.

**After G1.**
- **G3, missing is not empty:** 2 b and c, 6, 7, 10, 34 (repo/projects.ts, repo/pseudonyms.ts, repo/fieldwork.ts, repo/mutate.ts, and each list's own file). One shared helper first. The five lists of 7 without the profile can go beside G1. The profile's record goes with G7.
- **G4, interrupted changes know their computer:** 21, 29, 38, and 30 after a ruling (repo/txn.ts, repo/repo.ts, repo/pending-writes.ts, repo/incomplete-lines.ts, fs/shred.ts).
- **G6, sources that come late:** 16, 17, 25 a and b, 26, 33, 37 (repo/state.ts, repo/sources.ts, repo/assets.ts, repo/import-ops.ts, repo/review.ts, find/runner.ts, import/attach.ts, import/watch.ts). One shared question first: "was it removed here?". find/runner.ts after `wip/r1166-find`.

**After the branches that hold the same files.**
- **G5, backups and destruction:** 14 and 13 together, then 22, 23, 35 (export/backup.ts, retention.ts, repo/destroy.ts, destruction-record.ts, repo/governance-edit.ts). After `wip/fr839-destroy-texts`. 14 (ii) needs a ruling.
- **G7, imports and captures:** 18, 19, 36, the profile's record of 7 (import/bulk/, import/refman.ts, import/zotero-*.ts, capture/profile-capture.ts). After the Zotero, Calibre and capture-tool branches.

**Any time, small.**
- **G8, moving and opening:** 32 c, 40 a and b (move.ts, library.ts, service/routes/libraries.ts).
- **G9, sentences that exist and this computer's settings:** 28 a and c, 39 (repo/governance-edit.ts, service/routes/governance.ts, find/settings.ts, app-settings.ts, shell/library_window.rs).

**For the owner first.**
- **G10, needs words or a choice:** 9, 11 b, the certificate's line in 13, 25 c, 28 b, 31, 32 a, 40 c, truer sentences for 5, and FR-1017.
- **G11, before any screen offers a restore:** 41 with FR-1008, FR-1012, FR-1042 (restore-record.ts, repo/restore.ts; after `wip/r1166-restore`).

## For the records

- FR-820 says of its points that none can lose or expose data. Point 3, the scheduled checks, can lose the list (fault 7).
- FR-1009 and FR-746 (a) are wider than written (faults 13, 29).
- FR-790 lists that a cloud folder takes captures although the rules forbid it. New beside it, read by me: iCloud Drive on Windows is not known as a cloud folder at all (location.ts:96-105); neither are the other places named above, and the records have no line about it.
- SPEC.md:240-242 promises that the lock makes the second computer read-only and that a synced folder is supported for moving between computers. Faults 1, 5, 8 and 9 break that promise today.
