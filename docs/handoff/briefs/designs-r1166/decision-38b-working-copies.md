# Working copies outside the library (decision 38 b: FR-825 (3), FR-826, FR-831, FR-879)

Design paper, 25 December 2026. It replaces the paper of 16 December, which is lost (R1166).

Code read: `/home/user/wt/page` at `af85a1f8`. The next line is `wip/r1165-line` at `7a5e16ac`. Of the files named here, these differ there: `worker-client.ts` (line numbers 2 higher after :557), `transcript-segments.ts` (7 higher at the place named), the service's `errors.ts` (1 higher), `screens/Capture.tsx` (79 higher at the two places named), `screens/GovernanceSettings.tsx` (both numbers are given). No product line added there writes an unsealed file in a new place.

"Read" means read in the code. Nobody ran anything for this paper. What I infer, or know only in general, is marked.

Words used here:
- **Working copy:** an unsealed copy of something in an encrypted project, on disk for the length of a job.
- **Helper:** the media helper, which transcribes, reads scans, converts pictures and videos, and downloads.
- **Private folder:** the new place for working copies.
- **Clearing:** removing what a crash left behind.
- File names without a folder are in `packages/library/src/`. "service" is `apps/library-service/src/`, "shell" is `apps/desktop/src-tauri/src/`, "helper" is `services/media-worker/ao_worker/`, "shared" is `packages/shared/src/api/`, "command line" is `apps/cli/src/commands/`. "screens" and "components" are in `packages/ui/src/`.

## 1. In short

- The programs that transcribe, read scans and make viewing copies cannot read a sealed file. For each job the app makes an ordinary, unencrypted copy. Today it lies inside the library's folder, where a sync program can copy it away.
- After this work it lies in a private folder on the person's own computer. The library's folder no longer holds one. (One rare case waits for the owner's answer: section 6.)
- A copy goes when its job ends, fails or is stopped, when the project is locked, and when the app quits. After a crash it goes at the next start of the app, whichever library is opened then, and before anything in a library can be changed. (Section 8 names the exceptions.)
- The app says so, in the sentence the owner approved, beside the running job and in Governance.
- A file that waits for its turn has no copy yet. It is made when the turn comes.
- If this computer's disk has too little room for a copy, that job does not start, nothing is lost, files that fit go on, and the person is told.
- What a sync program has already copied away stays where it is. This work cannot call it back.
- Projects that are not encrypted work exactly as before.
- All six tasks can be built without another word from the owner. One question and five sentences are for them. Until they answer, the case in the question stays as it is today, and the app uses sentences it already has.

## 2. What the owner has already decided

- **The place**, 8 December (`docs/review/owner-answers-2026-12-08.md:54`): "(b) In a private folder on this computer, outside the library, removed when the job ends, when the project is locked and at every start of the app. A synced or shared library folder then never holds an unsealed copy; the price is that the copy is on the computer's own disk for the length of the job. | Note: as B but the app warns that a copy is being held in local memory".
- **What they had read** before choosing (`docs/review/final-review-for-the-owner.md:1977-1978`): the private folder is "the Mac's own per-user temporary place"; the copy is then "not on the library's disk"; a copy inside the library is "Good when the library is on an encrypted external disk".
- **The notice and its places**, 12 December (same answers file, section D; R1060, `LEDGER.md:4647`): "While this job runs, the app keeps a temporary, unencrypted copy in a private folder on this computer. It removes the copy when the job ends or you lock the project.", for encrypted projects, "Beside the running job and in Governance".
- **The lock** may take up to two seconds (same answers file, `:15`).
- **Rulings that bind the design.** When a lock has answered, no working copy can be reached by a name; overwriting may finish after that (R928 point 6). This "holds wherever it lives" (R840 point 5). When a destruction has reported success, no file in the library's working folder is a readable copy of what it destroyed (R896 point 2). A start overwrites what a destruction had set aside and only removes everything else (R896 point 5; comments in the code call it "R896 3").

So these are settled and not asked again: the place, when a copy is removed, that there is a notice, its words, and where it stands. "Local memory" in the note of 8 December means this computer's own disk: the notice they approved four days later says "in a private folder on this computer".

## 3. What happens today

### 3.1 Every working copy

`.tmp` is the hidden working folder inside the library.

| # | What lies unsealed | Where | Who reads it | How long | What removes it |
|---|---|---|---|---|---|
| 1 | The recording, scan, picture or video a job works on | `.tmp/worker-<id>/in/` (`worker-client.ts:806`, `:848-860`) | the helper's tools | the whole job, an hour for a long interview; and while it waits (FR-879): a recording for the one transcription at a time (`:1128`), the others for one of the helper's two places, which downloads use too (helper `jobs.py:23`, `app.py:254`) | the job's end (`worker-client.ts:1041`), the lock (`:810`), a destruction (`:822`); after a crash only the next opening **for writing** of the same library (`repo/repo.ts:623`, `worker-client.ts:1602`) |
| 2 | What the helper makes: a recognised scan and its text, a viewing copy, everything a link or channel capture downloads; and the tools' scratch files | the same folder: `out/`, `out/.work-<id>/` (helper `jobs.py:131-145`), `tmp/` (`worker-client.ts:1124`) | the helper, then the engine, which seals it | the job | as 1. A transcript's text is not here: it comes back in memory |
| 3 | A second copy of a finished viewing copy, to check that it carries no location | `.tmp/worker-proxy-<id>/check.<ext>` (`import/proxies.ts:319`, `:344`) | ExifTool, 120 seconds at most (`extract/exif.ts:18`) | seconds | its own end (`import/proxies.ts:395`). **Not the lock** (3.3) |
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

### 3.3 Four gaps (read, not shown by a test)

Gaps 1 and 2 were left out on purpose when the lock was repaired on 3 December (R840 point 5). FR-826 names the copies, but not that a lock can miss them. That should be added to the list.

1. **A lock can miss the check copy (row 3).** The helper's job has ended by then, so its lock listener is gone (`worker-client.ts:1016`), and the queue has none for the lock. A lock at that moment answers while `check.<ext>` is still being written or read. That is against R928 point 6. Task 4 closes it.
2. **A lock does not wait for Find's folder (row 6).** The service tells Find to stop (`state.ts:2969`) and then waits only for the helper's jobs (`:3018-3033`). The two inboxes (row 7) are not looked at. A publication that is still arriving there goes only when it is complete or its window is closed. That can be minutes after the lock has answered (service `routes/find-browser.ts:295`, `routes/your-library.ts:348`; five minutes at most from the browser, shared `find.ts:794`). Task 6 closes it.
3. **After a crash the copy can stay for a long time.** Only an opening for writing of the same library clears it. A drive in a drawer, or a library opened read-only, keeps it (`library.ts:308`; FR-826 (5)). An external drive that is pulled out in the middle of a job even carries the unsealed copy away with it: the app stops the job, but can no longer remove the copy (inferred). Tasks 1, 5 and 6 close this.
4. **The page browser's cleaning can skip a leftover** when its process number belongs to some other program by now, or is the service's own (`capture/page-fetch/work.ts:148`). Task 2 closes it.

### 3.4 The notice

It is on two screens already, for pasted web pages only: beside the running page (`components/PastePage.tsx:29`, `:353`) and under the pasted-address tick box in Governance (`screens/GovernanceSettings.tsx:1079`, next line `:1214`). There it is true. For the helper's jobs, imports and Find it would not be true today.

## 4. The design

### 4.1 One private folder for each running app

- **Place:** the temporary place this computer keeps for the person's own account (`os.tmpdir()`, its real path). On a Mac this is the place the owner read about. The shell already passes it on to the service (shell `helper_env.rs:15`).
- **Name:** `ao-copies-<process number>-<moment this process was started>-<random letters>`. No name of a project or a library is in it. 4.4 says what the first two are for.
- **Making it:** at the first job of an encrypted project, with `mkdtemp`. That call makes a new folder that only this person's account can open (0700), under a name nobody can foresee, and never through a link.
- **Before each use** the engine looks again: a real folder, the person's own, 0700, the one it made, and not inside the library (`fs/inside-library.ts` has that rule). If the system has cleared it away, a new one is made. Only this one function makes it. A job that today also makes the folders above its own (`import/bulk/run.ts:1056`) must not do so here, because that would skip the check.
- **If no safe folder can be made,** the job fails with today's words. The app never falls back to the library's folder.
- It is one new file in the engine, `working-copies.ts`. So the command line (`ao`), which also starts the helper, gets the same.

### 4.2 How a job gets its place

- One function gives a job its folder, once, when the job starts. Project not encrypted, and the case of section 6: `<library>/.tmp/<name>`, as today. Any other encrypted project: `<private folder>/<name>`. The names stay (`worker-…`, `batch-…`, `batch-dry-…`, `find-…`).
- **The job keeps that answer.** Bulk Import works its folder out anew at six points of a run (`import/bulk/run.ts:1053`, `:1080`, `:1089`, `:1119`, `:1224`, `:1229`). If the system cleared the private folder in between, the six would no longer agree.
- What removes, holds or overwrites a folder works by its path (`tmp-registry.ts:36`, `lock-overwrites.ts:120`, `destroy-jobs.ts:744`) and stays as it is. But the lists of folders in use and held know only names (`tmp-registry.ts:9`, `:18`), so no two folders may have the same one.
- **A helper job of an encrypted project then has two folders.** The private one holds `in/`, `out/` and all scratch files. The library's one receives only what is sealed already (`worker-client.ts:1693`, `:1737`). For a transcription both would be called `worker-<id>` (`transcription-jobs.ts:42`), so the library's one gets a name of its own. That name still begins with `worker-`, so that today's sweep knows a leftover of it, and it stands on the list of folders in use while the job runs (as `worker-client.ts:835` does today), or the sweep would take it. Both folders go at the job's end.
- **The helper needs no change.** It takes any absolute path (helper `app.py:106`, `:115`) and puts its scratch folder beside its output. The rule of allowed places is the engine's (`worker-client.ts:1448`, `:1685`). It looks at the file the job was asked for and at where the result goes. Both stay in the library, so nothing more is allowed to anybody, and a job's record never names the private folder.

### 4.3 What removes a copy

| When | What happens |
|---|---|
| The job ends, fails or is stopped; an import ends or pauses | Its own last step removes its folder, as today |
| "Lock project" | The listener that exists today removes the folder before the lock answers. An empty file keeps the place, so a helper that still writes cannot make the folder again. A helper job's bytes are overwritten after the two seconds, as today. The lock takes no longer than now. Only that project's jobs are touched |
| "Destroy raw data" on the file | As today: set aside, overwritten and removed before success is reported. No leftover of a crash can lie beside it, because the clearing comes first (4.4) |
| The library is closed or another one is opened | Each job ends or is broken off, and its last step removes the folder, also when that step comes after the close (4.7, Find) |
| The app quits | The jobs end first. The last step of the process itself then removes what is left in the private folder: helper jobs first, and for three seconds at most, because other last steps wait behind this one (service `end-process.ts:79-100`). It also runs when closing took too long and the service ends itself (service `main.ts:66`). If a helper may still be writing, an empty file keeps the place, as at a lock. What is left then goes at the next start |
| Killed, crashed, power cut | The next start of the app (4.4) |
| The system refuses a removal | The next clearing tries again. The app's log gets a line with numbers only, no path |

### 4.4 The next start

**When.** The service begins the clearing when it starts, beside the two folders it clears today (service `server.ts:201-207`). It does not wait for the end: an interrupted import can leave very many files, and the window waits at most 60 seconds for the service (shell `lib.rs:43`). Every opening of a library for writing does wait, as it waits today for the clearing of the library's own `.tmp` (`repo/repo.ts:765`). So nobody can press "Destroy raw data" before the leftovers are gone, and R896 point 2 holds for the private folder too. The clearing runs again wherever today's does: at each opening for writing, when the helper is connected, and at an unlock (`worker-client.ts:542`). So a removal that failed is soon tried again. The command line gets the same at its own openings.

**Whose folder it is.** The system can say when the program with a given number was started. (Linux: `/proc/<number>/stat`, with the id of this start of the computer. Mac: `/bin/ps -o lstart=`, in a fixed language and time zone. General knowledge; `capture/page-fetch/work.ts:98-111` asks both already, for other things.) A folder is a leftover if no program has its number now, or if the one that has it was started at another moment. That is right after a restart of the computer too. A folder whose program still runs is left alone: another copy of the app uses it. If the system does not answer, the folder stays and is looked at again the next time. In the app's own folder, whatever no job uses goes.

**How.** Only a real folder of this person with our name is taken, or the empty file left in the place of one, never a link. What a destruction had set aside is overwritten first, every file of it, by today's code (`removeStaleEntry`, `destroy-jobs.ts:780`). Everything else is only removed. An empty file then keeps the place until the next start, as at a lock: a helper ends itself when the app is gone (helper `__main__.py:161`), but it can write on for some seconds and would make its folder again (helper `jobs.py:131-145`).

So a leftover goes whichever library it came from, also if that library is not there, is read-only, or none is opened. The page browser's folders get the same rule (3.3, gap 4).

### 4.5 Room on this computer's disk

The private folder may be on another disk than the library, often a smaller one, and the whole computer needs that disk.

- **Before a copy is made** the engine asks how much room there is (`import/bulk/space.ts:45`, as imports do). It wants the size of the file plus the usual 200 MB (`:24`); for a scan or a viewing copy twice the size plus 200 MB, because the new file is written beside the copy (helper `video_proxy.py:95`). If there is less, nothing is written.
- **This gets a code word of its own**, kept in the job's record. Today a disk that is full while the copy is made is recorded only as "failed" (`worker-client.ts:1012`), and after a restart nobody can say why.
- **Viewing copies and text recognition:** the file stays waiting, and the queue goes on with the next. It is tried again at the next opening, at an unlock and when the helper is connected, so why it waits need not be stored. Today's code would try each file three times and mark it as failed, and a person would have to press "Try again" on every source (`import/proxies.ts:119-121`, `:262-273`; `import/ocr.ts:191-206`; service `routes/jobs.ts:54`).
- **The transcription list** asks before it starts a recording. One that does not fit is passed over and stays waiting; the next one runs. The list pauses only when none of the rest fits, and says why. "Continue" looks at all of them again. (Today it always takes the first, service `transcription-list.ts:215`. If it paused there, it would never get past it.)
- **Downloads:** nobody knows their size beforehand. A channel's run into an encrypted project asks this disk as well as the library's, with the same floor of 10 GB (`capture/download-run.ts:322`, `:335`; shared `background.ts:51`). A single link asks for 2 GB: most posts are small, and with 10 GB many people could no longer save one.
- **An import** asks each disk only for what goes there. Today the check of the Zotero database copy also wants room for all files the import will copy, on the disk where the database copy lies (`import/bulk/run.ts:684-696`, `:1262`; `import/zotero-local.ts:439`; `import/sqlite-copy.ts:196`). On two disks that would refuse an import that fits. So the database copy asks this disk for its own size and the plain margin (500 MB), and the files are checked on the library's disk. If both lie on one disk, it is asked for both, as today. Unpacked ZIP entries and files from Zotero Web already ask the disk they are written to (`import/bulk/scan.ts:342`, `import/zotero-web.ts:554`).
- If a disk fills during a job all the same, the job ends as it does today, and its folder goes.

### 4.6 Two changes inside a job

- **A file gets its copy when its turn comes (FR-879).** Today the engine decrypts first (`worker-client.ts:848`) and waits afterwards. The order is turned round. A recording: the turn, then the copy, then the start of the helper in the one step that looks at every stop (`:1142`). A scan, picture or video: the engine counts the jobs it has sent to the helper and makes the next copy only when fewer than two of them run. The turn is given back on every way out. (The earlier design had the copy first only because it changed nothing before that step: `docs/review/final-review/design-FR828P4.md:140`.)
- **The check of a viewing copy moves into the job.** The helper's result already lies unsealed in the job's own folder. ExifTool looks at that file before it is sealed. The second copy is never written, and the job's own lock and destruction steps cover the check. A lock ends the wait for ExifTool. A copy with a wrong location is refused as today, with the same reason.

### 4.7 Imports and Find: what has to come along

- `stored-copies.ts:36` removes the copy of a stored file only inside the library's `.tmp`. It must learn the private folder. Otherwise every stored file's copy would silently stay until the import ends.
- An import does not take in the library's own files, except those it unpacked itself (`run.ts:243`, `:1224`, `:1229`). The exception moves with the folder. A link in the person's source that leads into the private folder is refused, as one into the library is.
- Find accepts only a folder under `.tmp` (`find/fetch-file.ts:199`). It must accept the private one.
- Find's folder gets the lock listener that imports have, so it is gone before the lock answers. This folder has the same name at every try (`find/runner.ts:2285`). So the empty file that keeps the place must go when the work has ended, or the next try fails.
- **Find's last step must always run.** At a close Find waits five seconds for its work (`find/runner.ts:140`). Work that ends later leaves its folder on purpose, because the library's folder is no longer the app's to change (`:2385`, `:3569`). The private folder is always the app's, so there both places remove it.
- **The inboxes at a lock.** The lock decides file by file, by project. Find waits for one such file at a time and knows for which project (`find/runner.ts:3158`). A file that has arrived, but is not copied out yet, is in a second list with its project (`:3164`). The lock removes every file that is not for another project. The service writes the browser's file itself, so it can stop it. The sign-in window's file is written by the shell, which is told nothing about a lock. There the service removes the whole folder, unless a file for another project lies in it. The shell makes it only when it begins a fetch (shell `library_window.rs:2112`), so a fetch under way cannot put its file back. The person can fetch the publication again after the unlock.

### 4.8 The other states

| State | What happens |
|---|---|
| First use | Nothing is made until the first job of an encrypted project |
| A project that exists already | Nothing to convert. Old leftovers in the library's `.tmp` are cleared at its next opening, as today |
| Project locked | No key, so no job and no copy. A transcription cut by the lock runs again after the unlock, with a new copy, as today |
| Library read-only | No job starts, as today. Leftovers in the private folder still go at the start |
| Library on an external drive, a network place or in a synced folder | Nothing unsealed is written there. If the drive is pulled out, the app stops all work, as today (service `state.ts:2495`), and each job's last step removes its copy, which it can now reach. After a lock the drive no longer shows as in use because of a copy |
| The project's rules leave out "This computer", and the library is on a removable drive or in a place the app cannot tell | As today: in the library's folder, without the notice, until the owner has answered (section 6) |
| Two copies of the app at once (the app and the command line) | Each has its own folder and leaves the other's alone |
| An older version opens the library | It works as before: its copies lie in the library again, and the newer version clears their leftovers at the next opening. It does not know the private folder; what a crash left there goes at the next start of the newer version |
| The library's own path lies in the temporary place | Allowed. The private folder is beside it, not in it |

### 4.9 What is stored, what the audit log says, what stays

- One new code word is stored, "no room on this computer's disk": in the record of a job, of a paused transcription list and of a paused channel run. Such records hold code words already (`job-journal.ts:259`), so there is no new version of the format. An older version shows its general sentence, or none. No other field and no setting is new.
- The audit log keeps its one entry for each job: the kind of job, done on this computer (`worker-client.ts:739`). The private folder is not named there, nor in the job's record, an error, or the app's log.
- Results go into the library as today, sealed and through the transaction marker (R26). The private folder is no part of the library and needs no marker.
- Unchanged: the sealed folders of captures, the export, and what section 8 lists under "Must not break". `.tmp` itself keeps its rights (FR-826 (5) names them), because after the six tasks nothing unsealed of an encrypted project lies in it, but for the case of section 6.

### 4.10 The notice

- It shows only for an encrypted project, and only while a job of that project is under way. The source page cannot tell a job that waits from one that runs, so there it shows for both. In Governance it always shows for an encrypted project, and stands there twice: in "Processing location" for the helper's jobs and, as today, under the tick box for pasted addresses.
- It is true for each of these jobs. An encrypted project cannot hold a linked file (`repo/sources.ts:649`), so every recording, scan, picture or video is sealed and needs a copy. A download lies there until it is sealed.
- It shows only where the copies really lie in the private folder. So it comes with task 1 for the helper's jobs, with task 5 for imports, with task 6 for Find.
- Once in each section that lists running jobs, not once for each job. It is an ordinary paragraph outside the parts that a screen reader reads again at each change (`components/JobsIndicator.tsx:16` is such a part).
- The screens must know whose job it is, and whether it has a copy. A transcription's event names the project (service `transcriptions.ts:518`). An ordinary folder import has no working copy, so an import, its trial scan and a Zotero sync must each say when they have one (for the import: service `state.ts:1567`).
- The command line prints it once, before the work of such a job begins, as a progress line (`apps/cli/src/output.ts:58`). So `--json` output stays clean.

### 4.11 Other ways, and why not

- **The app's settings folder**, where `page-work` is: Time Machine and most backup programs copy it, so a recording could stay in backups for months. They leave the temporary place out (general knowledge; to be checked on a Mac).
- **In the library, with a warning or a mark for sync programs:** the owner chose (b). Each sync program has its own mark, and some have none.
- **No file at all, the bytes through a pipe:** the scan, picture and video tools need files. For speech nobody has checked it (`docs/review/final-review/design-FR828P4.md:364`). It could come later.
- **A disk in memory:** needs rights the app does not have, and a long video does not fit.
- **The helper clears up when the app dies:** one more part, in another language. The next start does it.
- **The process number alone, or the name of the program that has it now, to tell whose folder it is:** by the next start another program, or another copy of the app, can have that number. The copy could then stay for weeks. The moment of the start settles it.

## 5. Every sentence a person would read

No new label and no new accessible name. "Notice" is the approved sentence quoted in section 2, word for word (EXISTING: `components/PastePage.tsx:29`).

| Where the notice stands | When | With task |
|---|---|---|
| Library screen, under the background jobs (`screens/Library.tsx:995`) | a transcription of an encrypted project runs | 1 |
| Transcript page, under "Transcribing with the … model…" (`screens/TranscriptViewer.tsx:1075`) | the same | 1 |
| Source page, "Viewing copies and text recognition", under the list (`screens/SourceDetail.tsx:935`) | a job of an encrypted file is not finished and has not failed | 1 |
| Capture screen, "Downloads and transcriptions" (`screens/Capture.tsx:1534`) and "Capture queue" (`:1535`) | a download, a transcription or a capture of an encrypted project runs | 1 |
| Governance, card "Processing location", under its first line (`screens/GovernanceSettings.tsx:609`, next line `:735`); tied to the fields for text recognition, viewing copies and transcription as their description | the project is encrypted | 1 |
| Command line `transcribe`, `capture` and `import` | once, before the work begins | 1; `import` with 5 |
| Import: beside "Scanning… nothing is changed yet." (`screens/import/StepSource.tsx:199`), and in the step "Run" (`screens/import/StepRun.tsx:172`) | the trial scan or the import keeps a working folder | 5 |
| Zotero sync, under its progress line (`screens/ZoteroSync.tsx:866`), and the project's sync lines in the Library (`screens/LibraryZotero.tsx:153`) | a sync into an encrypted project keeps a working folder | 5 |
| Find and acquire, under the heading "Queue" (`screens/FindAcquire.tsx:2541`) | a file is fetched for an encrypted project | 6 |

**Too little room on this computer's disk.** Until the owner has approved the new sentence, the existing one shows.

| Where | EXISTING, until then | NEW, for the owner |
|---|---|---|
| Transcript page, also after a restart of the app; the import's trial scan | "The disk is full. Free some space and try again." (service `errors.ts:245`) | **N1:** "There is not enough free space on this computer's disk for this job. Free some space and try again." |
| Capture of a single link | "The disk became full during the download, so nothing of it was kept." (`capture/errors.ts:66`) | **N1** |
| Source page, a file that waits for room | "The viewing copy of … has not been made yet. It is made in the background; if the media helper is not running, it waits until it is running." and "Text recognition of … has not run yet. It runs in the background; …" (`screens/SourceDetail.tsx:1029`, `:1015`) | **N2**, in the place of what follows "yet.": "It waits until there is enough free space on this computer's disk." |
| Transcription list, when none of the rest fits | "Paused: something went wrong while transcribing. Press Continue to try again." (shared `background.ts:490`) | **N3:** "Paused: there is not enough free space on this computer's disk for the recordings that are left. Free some space, then press Continue." |
| Channel download | "Paused: the disk is nearly full. Free some space, then press Resume downloads." (shared `background.ts:362`) | **N4:** "Paused: this computer's disk is nearly full. Free some space, then press Resume downloads." |
| A running import, when a ZIP or a file from Zotero Web does not fit | "The import stopped because the disk is full. Free some space, then resume the import." (`import/bulk/space.ts:80`) | **N5:** "The import stopped because there is not enough free space on this computer's disk. Free some space, then resume the import." |

Why they are worth a word: today's sentences do not say which disk. A person whose library is on a large external drive would look at the wrong one. A shorter wording for N1, N3 and N5 would be "This computer's disk is full" in the place of "There is not enough free space on this computer's disk". But that is untrue when 20 GB are free and the recording is larger.

**Sentences that fit as they are and stay (EXISTING):**
- "The disk is full. Free some space and try again.", for any disk that fills in the middle of a job.
- Automatic transcription after a link capture: "The source was saved, but the transcript could not be made." (`capture/link-capture.ts:469`). Today a full disk leads to "…could not be stored." (`:470`), which is not what happened.
- Zotero or Calibre on this computer: "There is not enough free disk space to read the Zotero library; free some space and try again." (`import/zotero-local.ts:64`, `import/calibre.ts:37`). The check at the start of an import and the warning of its trial scan speak of the library's disk (`import/bulk/space.ts:75`) and now count only what goes there.
- The estimate before a channel download names the library's disk, where the videos end up (shared `background.ts:176-218`).
- Zotero sync: "The sync stopped because the disk is full. Free some space, then sync again." (shared `zotero-sync.ts:235`).
- Find: "A free copy was found, but it could not be downloaded just now. Try again later, or open one of the links." (shared `find.ts:141`) and "The file from your library could not be read, so it was not kept. Try again through your library." (`:702`).

Two more are **NEW** and belong to answers (b) and (c) in section 6:

- **N6**, with (b), in the places of the notice: "While this job runs, the app keeps a temporary, unencrypted copy in the library's folder. It removes the copy when the job ends or you lock the project." (The approved notice, with one part changed.)
- **N7**, with (c), where the job would be shown. Recommended: "This project's rules do not allow its data on this computer. This job needs a temporary, unencrypted copy here, so the app does not do it." Other: "The app does not do this job, because it needs a temporary, unencrypted copy on this computer and this project's rules do not allow that."

## 6. Question for the owner

**A project that must not be kept on this computer.** In Governance, under "Data residency", a project says "Where the library may be stored". Suppose "This computer" is not ticked and the library is on an external drive, because the recordings must stay on that drive. To transcribe one, the app needs an unencrypted copy for the length of the job. Where may that copy lie?

- **(a) In the private folder on this computer, as for every encrypted project.** The notice says so, and every start of the app clears what a crash left. But for the length of each job an unencrypted recording is on a computer that the project's rules leave out.
- **(b) On the drive, in the library's folder, as today. (Recommended.)** The recording does not leave the drive. The app says where the copy is (sentence N6). The price: after a crash, or if the drive is pulled out during a job, the copy stays on the drive until this library is opened again.
- **(c) Nowhere: the app does not do such jobs for this project.** No transcription, no text recognition, no viewing copies, no downloads of links. Sentence N7 says why.

(b) is only for a library on a drive. For a library in a synced or shared folder it is (a) or (c), because the owner has decided that such a folder never holds an unencrypted copy. A pasted web page, and a publication fetched through the library's window or the browser, already pass through this computer for a short time in every project (3.1, rows 7 and 8). The question is not about them.

**Why I ask.** The owner chose the private folder knowing that a copy inside the library is "Good when the library is on an encrypted external disk". They had not read that a project's own rules can leave out this computer. The app looks at this rule only when a library is moved, backed up or restored (`packages/core/src/governance/engine.ts:294-302`), never for a job. When it refuses a move it says "this project's rules do not allow its data there" (`:314`): its data, not only its library. That is why I recommend (b). A new project has "This computer" ticked (`packages/core/src/governance/schema.ts:234`). So the case is rare, and where it exists, somebody chose it.

**Ask it together with question 33** of the long page (`docs/review/final-review-for-the-owner.md:1515`, FR-790): what the app says when a library in a cloud-synced folder is opened, although the project's rules do not allow its data there. Both ask how far this rule reaches.

**Until there is an answer** nothing changes for such a project if its library is on a drive, or if the app cannot tell what kind of place it is in (`location.ts:113`). The copy stays in the library's folder, and no notice shows, because the approved one would be wrong there. A copy that has once been on this computer's disk cannot be taken back. For a library in a synced or shared folder the private folder is used at once, as the owner decided. Each of the three answers is one small task.

## 7. Tasks in order

Every task writes its tests first and takes the full process with two independent reviews, because each touches the lock and encryption. The tests use the stand-in helper of `fr825-worker-lock.test.ts`. **No task waits for the owner.**

The order follows what lies in a synced folder, and for how long. First the copy of the job that runs. Then copies that wait, which are rarer: the transcription list sends one recording at a time (service `transcription-list.ts:280`), so they come from starts by hand, several link captures at once, or the lists of several projects. Then imports, then publications.

Tasks 1 to 4 change the same files, so they follow each other. They go out in one build: on a small disk task 1 needs the check of task 2, and until task 4 the second copy of a viewing copy still lies in the library for some seconds. Task 5 needs tasks 1 and 2, task 6 needs task 1. Both can be built beside the others and go out alone.

**Task 1. The private folder for the helper's jobs, with the clearing and the notice (FR-825 (3), FR-826 (5) and (6), gap 3). Medium to large. Can start now.**
- Files: new `working-copies.ts`; `worker-client.ts`, `transcription-jobs.ts` (:42), `repo/repo.ts` (:765); service `server.ts`; command line `transcribe.ts`, `capture.ts`; one shared notice component, and the screens marked 1 in section 5.
- Fails today: during a transcription, a text recognition, a viewing copy and a link capture of an encrypted project, a walk through the whole library finds no unsealed byte (the check copy of task 4 left out).
- Fails today: a real second process is killed in the middle of a job. The next start removes its folder with the library closed, read-only or not there, also when another program, or the service itself, has its number by then. The folder of a process that still runs stays.
- The clearing: an opening for writing waits for it, so after a crash "Destroy raw data" leaves no readable copy (the coordinator then records that R896 point 2 also holds for the private folder). A set-aside folder is overwritten whole, also with more than 64 files. A removal that failed is tried again. A helper that outlives the crash cannot make its folder again.
- The folder is as in 4.1, and each row of the table in 4.3 has a test. The step at the quit ends in time. An unlock during another project's job takes neither of its two folders.
- No path of the private folder is in the job's record, the audit log, an error or the log. The places of a project that is not encrypted are the same, name for name. The case of section 6 is as today.
- The notice behaves as in 4.10.
- Each test sets a temporary place of its own, so that tests running side by side do not clear each other's folders.
- Existing tests that look for the copy in the library move with it: mainly `fr825-worker-lock`, `fr828-lock-overwrite`, `fr828-lock-aside`, `fr828-own-process`, `fr834-destroy-ends-jobs`, `fr834-review-fix`, `fr837-working-copies`, `capture/fr837-capture-copies`, `capture/fr848-raw-output`, and in the service `fr825-service-lock`, `fr828-service-lock-overwrite`, `fr834-service-destroy`.

**Task 2. Too little room, and the page browser's cleaning (4.5, gap 4). Medium. Can start after task 1; N1 to N4 can come later.**
- Files: `worker-client.ts`, `import/proxies.ts`, `import/ocr.ts`, `capture/link-capture.ts`, `capture/download-run.ts`, `lists/transcription-list.ts`, `capture/page-fetch/work.ts`; service `transcription-list.ts`, `transcriptions.ts`, `errors.ts`; shared `background.ts`.
- Fails today: of three recordings on the list the first does not fit; the other two are transcribed, then the list pauses with the first still waiting; with room again, "Continue" transcribes it.
- Fails today: a viewing copy and a scan that do not fit stay waiting, are not marked as failed, and do not stop the next file; they are made at the next opening with room.
- Fails today: a channel's run into an encrypted project pauses when this computer's disk is under the floor, although the library's drive has room. A single link does not start.
- Must hold: no file is made before the check; a transcription's reason is still known after a restart; a project that is not encrypted never asks this computer's disk.
- The page browser: a leftover goes also when another program, or the service itself, has its number by now.

**Task 3. A waiting file has no copy (FR-879). Medium. Can start after task 2.**
- Files: `worker-client.ts` (:848-860, :888, :1107-1160); new `fr879-copy-at-its-turn.test.ts`.
- Fails today: while one transcription of an encrypted project runs, a second one that waits has no unsealed file; while the helper is busy with two downloads, a scan that waits has none.
- Must hold: each gets its copy when its turn comes, and ends as today. A lock, a stop, a close or a destruction while it waits leaves no file. An error or a full disk while the copy is made gives the turn back, and the next one runs. A test keeps the engine's number and the helper's (`jobs.py:23`) the same.

**Task 4. No second copy for the check of a viewing copy (FR-826 (1), gap 1). Small. Can start after task 3.**
- Files: `worker-client.ts` (a check step before the result is sealed), `import/proxies.ts` (:340-352); new `import/fr826-check-copy.test.ts`.
- Fails today: the check never writes a file of its own; a lock during the check leaves nothing readable once it has answered.
- Must hold: a wrong location is still refused and nothing is stored; a destruction during the check works as today; a project that is not encrypted sees no difference.

**Task 5. Bulk Import, its trial scan and the Zotero sync (FR-826 (3), the place in FR-831). Medium. Can start after task 2; N5 can come later.**
- Files: `import/bulk/run.ts` (the places in 3.1, 4.2, 4.5 and 4.7), `stored-copies.ts`, `import/bulk/space.ts`, `import/zotero-local.ts`; for N5 also `import/zotero-sync.ts:565`, which knows a full disk by that sentence; the events (4.10), command line `import.ts`, and the screens marked 5 in section 5.
- Fails today: during an import of a ZIP, of Zotero Web, of Zotero and of Calibre, and during a trial scan, the library holds no unsealed byte.
- Must hold: **with the library on a large drive and little room on this computer, a Zotero import whose files fit on the drive starts and ends** (a test with two disks); a run keeps its place when the system clears the folder in the middle; a stored file's copy goes at once; lock, pause, resume and a late unpacking work as today; the person's own files are never removed; a link into the private folder is refused; the notice shows only if there is a working folder.

**Task 6. Find, and the inboxes at a lock (FR-826 (2), gap 2). Medium. Can start after task 1.**
- Files: `find/runner.ts` (:2285, :2385, :3466, :3569, and the two lists at :3158 and :3164), `find/fetch-file.ts` (:199), service `state.ts` (the lock), `routes/find-browser.ts`, `file-grants.ts`, `screens/FindAcquire.tsx`.
- Fails today: while a publication is fetched, the library holds no unsealed byte; when a lock has answered, neither Find's folder nor a file in an inbox for that project is there, also not one that was still arriving, and none comes back.
- Must hold: a file for another project stays and arrives, also one that has arrived and is not copied out yet; work that ends after the close leaves nothing; after the unlock the entry is offered again as today, and a new try works.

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
- After a crash the copy stays on this computer until the app is started again. Then it goes, with three exceptions: the system refuses the removal; it cannot say when a program was started, as on Windows, and some program has the old number; or the person has set another temporary place since.
- A large recording may be refused because this computer's disk is small, although the library's drive has room. That is the price of decision 38 (b).
- A job can now fill the disk the whole computer needs. The check knows how large a file is, not how much a tool or a download will write. The job then ends, and its room is free again.
- A ZIP whose contents are larger than the free room on this computer cannot be imported into an encrypted project. The trial scan meets this first. The person can unpack it and import the folder, which needs no working copy.
- While a job runs, any program under the person's own account can read the copy. That is so today as well, and the notice says there is a copy.
- What a sync program has already copied away stays with it, for example among its older versions (general knowledge). This work cannot call that back.
- At a normal end the copy is removed, not overwritten, as today. An SSD may keep old blocks, and a Mac's hourly snapshots may keep a removed file for a day. Only the encryption of the Mac's own disk covers that (general knowledge).
- If the person has set the temporary place to a folder that is itself synced, the app cannot know it.
- On some Linux systems the temporary place is in memory and small (general knowledge). The check in 4.5 then refuses large files.

**Not found out**
- Nothing here was tried on a Mac: that the temporary place reaches the service, that Time Machine leaves it out, that `/bin/ps` gives the moment of the start, what a forced quit leaves behind, that the service can clear the sign-in window's inbox under the shell. The figure for free room may leave out room a Mac would clear by itself; then a job that fits is refused. Windows was not looked at.
- Gaps 1 to 4 in 3.3 are read, not shown. Their tests come first in tasks 1, 2, 4 and 6.
- Whether FR-892 can happen with real queues.
- Whether the app's own window, or the helper's tools, keep pieces of an opened file somewhere of their own (picture and media caches, crash reports).
- How much scratch room the scan tool needs for a long scan.

## Rulings of the coordinator after the first reviews of task 1 (26 December 2026, 02:09 UTC; they count most)

1. The command line's `capture-profile` runs the same jobs with the same copies, so it prints the same approved notice, under the same conditions.
2. The four test files that still make a private folder in the machine's own `/tmp` (bulk, watch, zotero-local, profile-checks-service) each get a temporary place of their own.
3. A leftover that carries this app's own process number, and that this app did not make, is a leftover also when the moment of its start is not known.
4. A test for each rule named as missed by both reviews.
