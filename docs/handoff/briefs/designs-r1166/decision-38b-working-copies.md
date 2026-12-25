# Working copies outside the library (decision 38 b: FR-825 (3), FR-826, FR-831, FR-879)

Design paper, 25 December 2026. It replaces the paper of 16 December, which is lost (R1166).

Code read: `/home/user/wt/page` at `af85a1f8`. The next line is `wip/r1165-line` at `7a5e16ac`. Of the files named here, these differ there: `worker-client.ts` (line numbers 2 higher after :557), `transcript-segments.ts` (7 higher at the place named), the service's `errors.ts` (1 higher), `screens/Capture.tsx` (79 higher at the two places named), `screens/GovernanceSettings.tsx` (both numbers are given). No product line added there writes an unsealed file in a new place.

"Read" means read in the code. Nobody ran anything for this paper. What I infer, or know only in general, is marked.

Words used here:
- **Working copy:** an unsealed copy of something in an encrypted project, on disk for the length of a job.
- **Helper:** the media helper, which transcribes, reads scans, converts pictures and videos, and downloads.
- **Private folder:** the new place for working copies.
- File names without a folder are in `packages/library/src/`. "service" is `apps/library-service/src/`, "shell" is `apps/desktop/src-tauri/src/`, "helper" is `services/media-worker/ao_worker/`, and "screens" and "components" are in `packages/ui/src/`.

## 1. In short

- The programs that transcribe, read scans and make viewing copies cannot read a sealed file. For each job the app makes an ordinary, unencrypted copy. Today it lies inside the library's folder, where a sync program can copy it away.
- After this work, the working copies of an encrypted project lie in a private folder on the person's own computer. The library's folder no longer holds any.
- A copy goes when its job ends, fails or is stopped, when the project is locked, and when the app quits. After a crash it goes at the next start of the app, whichever library is opened then.
- The app says so, in the sentence the owner approved, beside the running job and in Governance.
- A recording that waits for its turn has no copy yet. It is made when the turn comes.
- If this computer's disk has too little room for the copy, the job does not start, nothing is lost, and the person is told.
- What a sync program has already copied away stays where it is. This work cannot call it back.
- Projects that are not encrypted work exactly as before.
- All five tasks can be built without another word from the owner. One question and two clearer sentences are for them to look at; nothing waits for these.

## 2. What the owner has already decided

- **The place**, 8 December (`docs/review/owner-answers-2026-12-08.md:54`): "(b) In a private folder on this computer, outside the library, removed when the job ends, when the project is locked and at every start of the app. A synced or shared library folder then never holds an unsealed copy; the price is that the copy is on the computer's own disk for the length of the job. | Note: as B but the app warns that a copy is being held in local memory".
- **What they had read** before choosing: "the Mac's own per-user temporary place", and that the copy is then "not on the library's disk" (`docs/review/final-review-for-the-owner.md:1978`).
- **The notice and its places**, 12 December (same answers file, section D; R1060, `LEDGER.md:4647`): "While this job runs, the app keeps a temporary, unencrypted copy in a private folder on this computer. It removes the copy when the job ends or you lock the project.", for encrypted projects, "Beside the running job and in Governance".
- **The lock** may take up to two seconds (same answers file, `:15`).
- **Rulings that bind the design.** When a lock has answered, no working copy can be reached by a name; overwriting may finish after that (R928 point 6). This "holds wherever it lives" (R840 point 5). When a destruction has reported success, no file in the library's working folder is a readable copy of what it destroyed; a start overwrites only what a destruction had set aside (R896 points 2 and 3).

So these are settled and not asked again: the place, when a copy is removed, that there is a notice, its words, and where it stands. "Local memory" in the note of 8 December means this computer's own disk: the notice they approved four days later says "in a private folder on this computer".

## 3. What happens today

### 3.1 Every working copy

`.tmp` is the hidden working folder inside the library.

| # | What lies unsealed | Where | Who reads it | How long | What removes it |
|---|---|---|---|---|---|
| 1 | The recording, scan, picture or video a job works on | `.tmp/worker-<id>/in/` (`worker-client.ts:806`, `:848-860`) | the helper's tools | the whole job, an hour for a long interview; a recording also while it waits for the one transcription at a time (`:1128`, FR-879) | the job's end (`:1041`), the lock (`:810`), a destruction (`:822`); after a crash only the next opening **for writing** of the same library (`repo/repo.ts:623`, `worker-client.ts:1602`) |
| 2 | What the helper makes: a recognised scan and its text, a viewing copy, everything a link or channel capture downloads; and the tools' scratch files | the same folder: `out/`, `out/.work-<id>/` (helper `jobs.py:131-141`), `tmp/` (`worker-client.ts:1124`) | the helper, then the engine, which seals it | the job | as 1. A transcript's text is not here: it comes back in memory |
| 3 | A second copy of a finished viewing copy, to check that it carries no location | `.tmp/worker-proxy-<id>/check.<ext>` (`import/proxies.ts:319`, `:344`) | ExifTool, 120 seconds at most (`extract/exif.ts:18`) | seconds | its own end (`:395`). **Not the lock** (3.3) |
| 4 | Bulk Import: unpacked ZIP entries, files fetched from Zotero Web, a whole copy of the Zotero or Calibre database | `.tmp/batch-<id>/` (`import/bulk/run.ts:1053`; writers: `import/bulk/scan.ts:314`, `import/zotero-web.ts:627`, `import/zotero-local.ts:428`, `import/calibre.ts:210`) | the import | a stored file's copy goes at once (`stored-copies.ts:32`); the rest until the run ends or pauses | end or pause (`run.ts:1085`), lock (`:1075`), after a crash as 1 |
| 5 | The same during the import's trial scan | `.tmp/batch-dry-<id>/` (`run.ts:3395`) | the scan | the scan | its end, the lock, after a crash as 1 |
| 6 | A publication that Find fetches or is handed | `.tmp/find-<id>/` (`find/runner.ts:2285`, `:3466`; `find/fetch-file.ts:420`) | the check that it is the right paper | minutes at most | its own end (`runner.ts:2385`, `:3569`). The lock does not wait for it (3.3) |
| 7 | A publication on its way from the library's sign-in window or the browser extension | outside the library, in the app's settings folder: `library-inbox` (shell `library_window.rs:102`), `browser-inbox` (service `routes/find-browser.ts:60`) | Find | while it arrives and until Find has taken it | its own end and the app's start; for the sign-in window's also the quit. Not the lock (3.3) |
| 8 | A pasted web page while it loads | outside the library: `page-work` in the settings folder (`capture/page-fetch/work.ts:9`) | the page browser | the capture | end, lock, quit, start |

### 3.2 Looked at, and not a working copy

I searched the engine, the service, the command line and the shell for every place that opens a sealed file or writes a file, and looked at each.

- Capture folders (`capture/link-capture.ts:355`, `capture/page-capture.ts:112`, `capture/browser-capture.ts:291`) and edited transcripts (`transcript-segments.ts:434`) hold sealed files only.
- The search index of an encrypted project is in memory (`index/db.ts:7`). Recordings and pictures are played from memory. Backups are sealed.
- A file added by hand, a watched folder and an ordinary folder import are sealed straight from the person's own file.
- One more check copy belongs to the export to open formats (`export/project-export.ts:661`). No screen or command can start that export (it is only listed at `index.ts:333`).

### 3.3 Four gaps I found on the way (read, not shown by a test)

1. **A lock can miss the check copy (row 3).** The helper's job has ended by then, so its lock listener is gone (`worker-client.ts:1016`), and the queue has none for the lock. A lock at that moment answers while `check.<ext>` is still being written or read. That is against R928 point 6. FR-826 (1) names the copy, but not this. It should be listed as a fault. Task 2 closes it.
2. **A lock does not wait for Find's folder (row 6).** The service tells Find to stop (`state.ts:2969`) and then waits only for the helper's jobs (`:3018-3033`). The two inboxes (row 7) are not looked at. A publication that is still arriving there goes only when it is complete or its window is closed. That can be minutes after the lock has answered (service `routes/find-browser.ts:295`, `routes/your-library.ts:348`; five minutes at most from the browser, `packages/shared/src/api/find.ts:794`). Task 5 closes it.
3. **After a crash the copy can stay for a long time.** Only an opening for writing of the same library clears it. A drive in a drawer, or a library opened read-only, keeps it (`library.ts:308`; FR-826 (5)). An external drive that is pulled out in the middle of a job even carries the unsealed copy away with it: the app stops the job, but can no longer remove the copy (inferred). Tasks 3 to 5 close this.
4. **The page browser's cleaning can skip a leftover** when its process number belongs to some other program by now, or is the service's own (`capture/page-fetch/work.ts:148`). Task 3 closes it.

### 3.4 The notice

It is on two screens already, for pasted web pages only: beside the running page (`components/PastePage.tsx:29`, `:353`) and under the pasted-address tick box in Governance (`screens/GovernanceSettings.tsx:1079`, next line `:1214`). There it is true. For the helper's jobs, imports and Find it would not be true today.

## 4. The design

### 4.1 One private folder for each running app

- **Place:** the temporary place this computer keeps for the person's own account (`os.tmpdir()`, its real path). On a Mac this is the place the owner read about. The shell already passes it on to the service (shell `helper_env.rs:15`).
- **Name:** `ao-copies-<process number>-<random letters>`. No name of a project or a library is in it.
- **Making it:** at the first job of an encrypted project, with `mkdtemp`. That call makes a new folder that only this person's account can open (0700), under a name nobody can foresee, and never through a link.
- **Before each use** the engine looks again: a real folder, the person's own, 0700, the same folder it made, and not inside the library (`fs/inside-library.ts` has that rule). If the system has cleared the folder away, a new one is made. Only this one function makes it. Where a job today also makes the folders above its own (`import/bulk/run.ts:1056`), it must not do so here, because that would skip the check.
- **If no safe folder can be made,** the job fails with today's words. The app never falls back to the library's folder.
- It is one new file in the engine, `working-copies.ts`, so the command line (`ao`), which also starts the helper, gets the same.

### 4.2 How a job gets its place

- One function gives every job its folder. Project not encrypted: `<library>/.tmp/<name>`, as today. Encrypted: `<private folder>/<name>`. The names stay (`worker-…`, `batch-…`, `batch-dry-…`, `find-…`).
- Whatever removes, holds or overwrites a folder works by its path and its name (`tmp-registry.ts:36`, `lock-overwrites.ts:120`, `destroy-jobs.ts:744`). It goes on working unchanged.
- A helper job of an encrypted project then has two folders. The private one holds `in/`, `out/` and all scratch files. The library's one receives only what is sealed already (`worker-client.ts:1693`, `:1737`). One trap: for a transcription, that second folder is `.tmp/worker-<id>/transcript` (`transcription-jobs.ts:42`) and today goes with the first. Both must go at the job's end.
- **The helper needs no change.** It takes any absolute path (helper `app.py:106`, `:115`) and puts its scratch folder beside its output. The rule of allowed places is the engine's (`worker-client.ts:1448`, `:1685`). It looks at the file the job was asked for and at where the result goes. Both stay in the library, so nothing more is allowed to anybody, and a job's record never names the private folder.

### 4.3 What removes a copy

| When | What happens |
|---|---|
| The job ends, fails or is stopped; an import ends or pauses | Its own last step removes its folder, as today |
| "Lock project" | The listener that exists today removes the folder before the lock answers. An empty file keeps the place, so a helper that still writes cannot make the folder again. A helper job's bytes are overwritten after the two seconds, as today. The lock takes no longer than now. Only that project's jobs are touched |
| "Destroy raw data" on the file | As today: set aside, overwritten and removed before success is reported. The rule of R896 point 2 then covers the private folder too |
| The library is closed or another one is opened | Each job ends or is broken off, and its last step removes the folder |
| The app quits | The jobs end first. The last step of the process itself then removes the whole private folder. This step also runs when closing took too long and the service ends itself (service `main.ts:66`, `end-process.ts`; `helper-process.ts:129` uses the same step today). If a helper may still be writing, an empty file keeps the place, as at a lock |
| Killed, crashed, power cut | The next start of the app (4.4) |
| The system refuses a removal | The next of these steps tries again. The app's log gets a line with numbers only, no path |

### 4.4 The next start

The service already clears two folders when it starts, before any library opens (service `server.ts:201-207`). A third call looks in the temporary place for folders with our name. It takes only real folders of this person (or the empty file that a quit left in the place of one), never a link, and removes one if

- its process is gone, or
- its number is this process's own, but the folder is not, or
- it was last changed before this computer was started (after a restart the number may belong to another program).

Any other folder is left alone: another copy of the app that is running uses it. In rare cases some other program has got its number since. Then it goes at the first start of the app after the computer was restarted. The page browser's cleaning gets the same rule (3.3, point 4).

- So a leftover goes whichever library it came from, also if that library is not there, is read-only, or none is opened.
- The start does not wait for the end of the clearing. An interrupted import can leave very many files, and the window waits at most 60 seconds for the service (shell `lib.rs:43`).
- What a destruction had set aside comes first and must also be overwritten. For this the lock's way is used: open the files, remove their names at once, overwrite them afterwards (`lock-overwrites.ts:120`). So none of these has a name left when a library opens.
- The command line clears in the same way when it first makes a folder of its own.

### 4.5 Room on the disk

The private folder may be on another disk than the library.

- Before a copy is made, the engine asks how much room this computer's disk has (`import/bulk/space.ts:45`, as imports do). It wants the size of the file plus the usual 200 MB (`:24`). If there is less, nothing is written and the job ends as on a full disk, with today's words (section 5).
- What the tools write on top cannot be known beforehand, nor how large a download will be. If the disk fills during the job, the job ends as it does today.
- **A transcription list pauses** at such a recording and keeps it waiting. Today it marks a failed recording and goes on (service `transcription-list.ts:305`). On a small disk a whole list would fail overnight.
- **A channel's download run** watches only the library's disk (`capture/download-run.ts:321`, `:334`). For an encrypted project it also asks for room for the next video on this computer's disk, and pauses with the sentence it has.
- **An import** counts the copy of the Zotero database on the library's disk (`space.ts:72`). It is counted there only if both places are on one disk. The copy has its own check already (`zotero-local.ts:64`).

### 4.6 Two changes inside a job

- **A recording gets its copy when its turn comes (FR-879).** Today the engine decrypts first (`worker-client.ts:848`) and then waits for the turn (`:1128`). The order is turned round: the turn, then the copy, then the start of the helper in the one step that looks at every stop (`:1142`). The turn is given back on every way out. The earlier design had the copy first only because it changed nothing before that step (`docs/review/final-review/design-FR828P4.md:140`). Scans, pictures and videos need nothing here: their queue gives the helper one file at a time (`import/proxies.ts:134`), and the helper starts it at once (helper `jobs.py:291`).
- **The check of a viewing copy moves into the job.** The helper's result already lies unsealed in the job's own folder. ExifTool looks at that file before it is sealed. The second copy is never written, and the job's own lock and destruction steps cover the check. A lock ends the wait for ExifTool. A copy with a wrong location is refused as today, with the same reason.

### 4.7 Imports and Find: what has to come along

- `stored-copies.ts:36` removes the copy of a stored file only inside the library's `.tmp`. It must learn the private folder. Otherwise every stored file's copy would silently stay until the import ends.
- An import does not take in the library's own files, except those it unpacked itself (`run.ts:243`, `:1224`, `:1229`). The exception moves with the folder. A link in the person's source that leads into the private folder is refused, as one into the library is.
- Find accepts only a folder under `.tmp` (`find/fetch-file.ts:199`). It must accept the private one.
- Find's folder gets the lock listener that imports have, so it is gone before the lock answers. This folder has the same name at every try (`find/runner.ts:2285`). So the empty file that keeps the place must go when the work has ended, or the next try fails.
- **The inboxes at a lock.** The whole app waits for one such file at a time (`find/runner.ts:3158`). Unless that one is for another project, the lock clears both inboxes. The service writes the browser's itself, so it can stop. The sign-in window's is written by the shell, which is told nothing about a lock. There the service removes the whole folder. The shell makes it only when it begins a fetch (shell `library_window.rs:2112`), so a fetch under way cannot put its file back. The person can fetch the publication again after the unlock.

### 4.8 The other states

| State | What happens |
|---|---|
| First use | Nothing is made until the first job of an encrypted project |
| A project that exists already | Nothing to convert. Old leftovers in the library's `.tmp` are cleared at its next opening, as today |
| Project locked | No key, so no job and no copy. A transcription cut by the lock runs again after the unlock, with a new copy, as today |
| Library read-only | No job starts, as today. Leftovers in the private folder still go at the start |
| Library on an external drive, a network place or in a synced folder | Nothing unsealed is written there. If the drive is pulled out, the app stops all work, as today (service `state.ts:2495`), and each job's last step removes its copy, which it can now reach. After a lock the drive no longer shows as in use because of a copy |
| Two copies of the app at once (the app and the command line) | Each has its own folder and leaves the other's alone |
| An older version opens the library | It works as before: its copies lie in the library again, and the newer version clears their leftovers at the next opening. It does not know the private folder; what a crash left there goes at the next start of the newer version |
| The library's own path lies in the temporary place | Allowed. The private folder is beside it, not in it |

### 4.9 What is stored, what the audit log says, what stays

- Nothing new is stored in the library: no field, no setting, no new version of the format.
- The audit log keeps its one entry for each job: the kind of job, done on this computer (`worker-client.ts:739`). The private folder is not named there, nor in the job's record, an error, or the app's log.
- Results go into the library as today, sealed and through the transaction marker (R26). The private folder is no part of the library and needs no marker.
- Unchanged: projects that are not encrypted, the lock's two seconds, the certificate of a destruction, the sealed folders of captures, the export. `.tmp` itself keeps its rights (FR-826 (5) names them), because after tasks 2 to 5 nothing unsealed of an encrypted project lies in it.

### 4.10 The notice

- It shows only for an encrypted project, and only while a job of that project is under way. The source page cannot tell a job that waits from one that runs, so there it shows for both. In Governance it always shows for an encrypted project. It then stands twice on that screen: in "Processing location" for the helper's jobs and, as today, under the tick box for pasted addresses.
- It is true for each of these jobs. An encrypted project cannot hold a linked file (`repo/sources.ts:649`), so every recording, scan, picture or video is sealed and needs a copy. A download lies there until it is sealed.
- It shows only where the copies really lie in the private folder. So it comes with task 3 for the helper's jobs, with task 4 for imports, with task 5 for Find.
- Once in each section that lists running jobs, not once for each job. It is an ordinary paragraph outside the parts that a screen reader reads again at each change (`components/JobsIndicator.tsx:16` is such a part).
- The Library screen knows whose job it is: the event names the project (service `transcriptions.ts:518`). A folder import has no working copy, so the import's own event must say whether there is one (service `state.ts:1567`).

### 4.11 Other ways, and why not

- **The app's settings folder**, where `page-work` is: Time Machine and most backup programs copy it, so a recording could stay in backups for months. They leave the temporary place out (general knowledge; to be checked on a Mac).
- **In the library, with a warning or a mark for sync programs:** the owner chose (b). Each sync program has its own mark, and some have none.
- **No file at all, the bytes through a pipe:** the scan, picture and video tools need files. For speech nobody has checked it (`docs/review/final-review/design-FR828P4.md:364`). It could come later.
- **A disk in memory:** needs rights the app does not have, and a long video does not fit.
- **The helper clears up when the app dies:** one more part, in another language. The next start does it.
- **A lock file, or the start time of each process, to tell whose folder it is:** more parts. The three rules in 4.4 are enough.

## 5. Every sentence a person would read

No new label and no new accessible name. "Notice" is the approved sentence quoted in section 2, word for word (EXISTING: `components/PastePage.tsx:29`).

| Where the notice stands | When | With task |
|---|---|---|
| Library screen, under the background jobs (`screens/Library.tsx:995`) | a transcription of an encrypted project runs | 3 |
| Transcript page, under "Transcribing with the … model…" (`screens/TranscriptViewer.tsx:1075`) | the same | 3 |
| Source page, "Viewing copies and text recognition", under the list (`screens/SourceDetail.tsx:935`) | a job of an encrypted file is not finished and has not failed | 3 |
| Capture screen, "Downloads and transcriptions" (`screens/Capture.tsx:1534`) and "Capture queue" (`:1535`) | a download, a transcription or a capture of an encrypted project runs | 3 |
| Governance, card "Processing location", under its first line (`screens/GovernanceSettings.tsx:609`, next line `:735`); tied to the fields for text recognition, viewing copies and transcription as their description | the project is encrypted | 3 |
| Import, step "Run" (`screens/import/StepRun.tsx:172`) | the import keeps a working folder | 4 |
| Find and acquire, under the heading "Queue" (`screens/FindAcquire.tsx:2541`) | a file is fetched for an encrypted project | 5 |

| Too little room on this computer's disk | Sentence | EXISTING or NEW |
|---|---|---|
| Transcript page | "The disk is full. Free some space and try again." | EXISTING, service `errors.ts:245`. It does not say which disk. N1 would |
| Source page, viewing copy or text recognition | "The viewing copy of … could not be made: the media helper could not finish it (3 attempts)." with "Try again" | EXISTING, `screens/SourceDetail.tsx:299`. It does not say why. N2 would |
| Transcription list | "Paused: something went wrong while transcribing. Press Continue to try again." | EXISTING, `packages/shared/src/api/background.ts:490` |
| Channel download | "Paused: the disk is nearly full. Free some space, then press Resume downloads." | EXISTING, `background.ts:362` |
| Link capture | "The disk became full during the download, so nothing of it was kept." | EXISTING, `capture/errors.ts:66` |
| Import | "The import stopped because the disk is full. Free some space, then resume the import." | EXISTING, `import/bulk/space.ts:80` |
| Import from Zotero or Calibre on this computer | "There is not enough free disk space to read the Zotero library; free some space and try again." (the same for Calibre) | EXISTING, `import/zotero-local.ts:64`, `import/calibre.ts:37` |
| **N1**, transcript page, instead of the first line | Recommended: "There is not enough free space on this computer's disk for this job. Free some space and try again." Other: "This computer's disk is full. Free some space and try again." | **NEW** |
| **N2**, source page, the reason in the second line | Recommended: "there is not enough free space on this computer's disk". Other: "this computer's disk is full" | **NEW** |

N1 and N2 are for the owner to approve. Nothing waits for them: until then the existing sentences show. They matter to a person whose library is on a large external drive. "The disk is full" would send them to the wrong disk.

Two more are **NEW** and needed only if the owner chooses (b) or (c) in section 6:

- **N3**, with (b), in the places of the notice: "While this job runs, the app keeps a temporary, unencrypted copy in the library's folder. It removes the copy when the job ends or you lock the project." (The approved notice, with one part changed.)
- **N4**, with (c), where the job would be shown. Recommended: "This project's rules do not allow its data on this computer. This job needs a temporary, unencrypted copy here, so the app does not do it." Other: "The app does not do this job, because it needs a temporary, unencrypted copy on this computer and this project's rules do not allow that." (Today's refusal of a move already says "this project's rules do not allow its data there", `packages/core/src/governance/engine.ts:314`.)

## 6. Question for the owner

**A project that must not be kept on this computer.** In Governance, "Data residency", a project can say where the library may be stored. "This computer" is ticked unless somebody took the tick away (`packages/core/src/governance/schema.ts:234`). Suppose "This computer" is not ticked and only "Removable drives" is, because the recordings must stay on one encrypted drive. To transcribe one, the app needs an unencrypted copy for the length of the job. Where may that copy lie, for such a project?

- **(a) In the private folder on this computer, as for every encrypted project. (Recommended.)** The tick boxes go on saying where the library is stored. The notice tells the person about the copy. A pasted web page already works this way.
- **(b) In the library's folder on that drive, as today.** This computer's disk never holds a copy. But if a program copies that folder elsewhere, the unencrypted copy can go with it. The approved notice would be wrong there, so sentence N3 is needed.
- **(c) The app does not do such jobs for that project:** no transcription, no text recognition, no viewing copies, no downloads of links. Sentence N4 says so.

Why I ask: today this rule is looked at only when a library is moved, backed up or restored (the rule: `packages/core/src/governance/engine.ts:294-302`), never for a job, and decision 38 does not mention it. Until there is an answer, (a) is built, because decision 38 makes no exception. (b) or (c) would be one small task more.

## 7. Tasks in order

Every task writes its tests first and takes the full process with two independent reviews, because each touches the lock and encryption. The tests use the stand-in helper that `fr825-worker-lock.test.ts` has. **No task waits for the owner.** Tasks 1 to 3 change the same file, so they follow each other. Tasks 4 and 5 need task 3, not each other. Each can ship alone.

The order follows how much lies in a synced folder, and for how long: recordings that wait, then all helper jobs, then imports, then publications. Task 2 is small and comes before task 3 because it closes a gap at the lock and leaves task 3 one copy less to move.

**Task 1. A waiting recording has no copy (FR-879). Medium. Can start now.**
- Files: `worker-client.ts` (:848-860, :1107-1160); new `fr879-slot-before-copy.test.ts`.
- Fails today: while one transcription of an encrypted project runs, a second one that waits has no unsealed file.
- Must hold: it gets its copy when its turn comes, and ends as today. A lock, a stop, a close or a destruction while it waits leaves no file. An error or a full disk while the copy is made gives the turn back, and the next recording runs.

**Task 2. No second copy for the check of a viewing copy (FR-826 (1), gap 1 in 3.3). Small. Can start now, after task 1.**
- Files: `worker-client.ts` (a check step before the result is sealed), `import/proxies.ts` (:340-352); new `import/fr826-check-copy.test.ts`.
- Fails today: the check never writes a file of its own; a lock during the check leaves nothing readable once it has answered.
- Must hold: a wrong location is still refused and nothing is stored; a destruction during the check works as today; a project that is not encrypted sees no difference.

**Task 3. The private folder for all jobs of the helper, with the notice (FR-825 (3), FR-826 (5) and (6), gaps 3 and 4). Large. Can start now, after task 2.**
- Files: new `working-copies.ts`; `worker-client.ts`, `lock-overwrites.ts` (used at the start too), `capture/page-fetch/work.ts`, `capture/download-run.ts`; service `server.ts`, `transcription-list.ts`; one shared notice component, and the screens marked 3 in section 5.
- Fails today: during a transcription, a text recognition, a viewing copy and a link capture of an encrypted project, a walk through the whole library finds no unsealed byte.
- Fails today: a real second process is killed in the middle of a job; the next start removes its folder with the library closed, read-only or not there. It leaves the folder of a process that is still running. It removes one that is older than the computer's last start although its number is in use, and one with the service's own number.
- The folder: 0700, the person's own, never through a link, never in the library, made again if it is gone; no job if it cannot be made.
- Gone after an end, a failure, a stop, a close, a normal quit, a forced quit; after a lock before its answer; after a destruction before its success.
- No path of the private folder in the job's record, the audit log, an error or the log. The places of a project that is not encrypted are the same, name for name.
- Too little room: no file is made, the existing sentence shows, the list pauses. The library's drive goes away during a job: the copy is gone.
- The notice: only for an encrypted project, only while a job is under way, once in a section, not read again at each step.
- Each test sets a temporary place of its own, so that tests running side by side do not clear each other's folders.
- The coordinator records that R896 point 2 now also holds for the private folder.
- Existing tests that look for the copy in the library move with it: mainly `fr825-worker-lock`, `fr828-lock-overwrite`, `fr828-lock-aside`, `fr828-own-process`, `fr834-destroy-ends-jobs`, `fr834-review-fix`, `fr837-working-copies`, `capture/fr837-capture-copies`, `capture/fr848-raw-output`, and in the service `fr825-service-lock`, `fr828-service-lock-overwrite`, `fr834-service-destroy`.

**Task 4. Bulk Import and its trial scan (FR-826 (3), the place in FR-831). Medium. No word needed; after task 3.**
- Files: `import/bulk/run.ts` (the places in 3.1 and 4.7), `stored-copies.ts`, `import/bulk/space.ts`, the import's event (service `state.ts:1567`), `screens/import/StepRun.tsx`.
- Fails today: during an import of a ZIP, of Zotero Web, of Zotero and of Calibre, and during a trial scan, the library holds no unsealed byte.
- Must hold: a stored file's copy goes at once; lock, pause, resume and a late unpacking work as today; the person's own files are never removed; a link into the private folder is refused; the notice shows only if there is a working folder.

**Task 5. Find, and the inboxes at a lock (FR-826 (2), gap 2). Medium. No word needed; after task 3.**
- Files: `find/runner.ts` (:2285, :3466), `find/fetch-file.ts` (:199), service `state.ts` (the lock), `routes/find-browser.ts`, `file-grants.ts`, `screens/FindAcquire.tsx`.
- Fails today: while a publication is fetched, the library holds no unsealed byte; when a lock has answered, neither Find's folder nor a file in an inbox for that project is there, also not one that was still arriving, and none comes back.
- Must hold: a file for another project stays and arrives; after the unlock the entry is offered again as today, and a new try works.

**At any time:** the check with the real queues that FR-892 asks for. Small, a test only.

**Later, listed, not part of this:**
- `page-work` and the two inboxes leave the settings folder for the temporary place too, once a look on a Mac shows what a backup copies.
- FR-857 (links on a Mac) waits for a test run on a Mac.
- FR-882 (an import's files are removed, not overwritten, at a lock), FR-891, FR-826 (4) and Windows stay as they are listed.
- If the export to open formats ever gets a button, its check copy uses the private folder.

## 8. Risks, limits, and what I could not find out

**Must not break**
- The lock's two seconds, and that nothing can be read by a name once it has answered.
- The certificate of a destruction.
- Projects that are not encrypted: their places and names stay.
- The person's own files: only folders the app made itself are ever removed.

**Limits to say openly**
- A large recording may be refused because this computer's disk is small, although the library's drive has room. That is the price of decision 38 (b).
- While a job runs, any program under the person's own account can read the copy. That is so today as well, and the notice says there is a copy.
- What a sync program has already copied away stays with it, for example among its older versions (general knowledge). This work cannot call that back.
- After a crash the copy stays on this computer until the app is started again.
- At a normal end the copy is removed, not overwritten, as today. An SSD may keep old blocks, and a Mac's hourly snapshots may keep a removed file for a day. Only the encryption of the Mac's own disk covers that (general knowledge).
- If the person has set the temporary place to a folder that is itself synced, the app cannot know it. If they change that setting between a crash and the next start, the leftover is not found.
- On some Linux systems the temporary place is in memory and small. The check in 4.5 then refuses large files.
- If the computer's clock is set forward while a second copy of the app is working, its folder can be taken for an old one. That job then fails and can be run again.

**Not found out**
- Nothing here was tried on a Mac: that the temporary place reaches the service, that Time Machine leaves it out, what a forced quit leaves behind, that the service can clear the sign-in window's inbox under the shell. Windows was not looked at.
- Gaps 1 to 4 in 3.3 are read, not shown. Their tests come first in tasks 2, 3 and 5.
- Whether FR-892 can happen with real queues.
- Whether the app's own window, or the helper's tools, keep pieces of an opened file somewhere of their own (picture and media caches, crash reports).
- How much scratch room the scan tool needs for a long scan.
