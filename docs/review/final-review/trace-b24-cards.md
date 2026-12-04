# Trace: check cards b24-1, b24-2, b24-5 against the screens (read-only; checkout kg-join, branch r25-join)

Nothing was run, built, edited or committed. Paths: UI = `packages/ui/src`, SVC = `apps/library-service/src`, LIB = `packages/library/src`, EXT = `apps/browser-extension/src`, CORE = `packages/core/src`. All under `/home/user/AlexandrineOxiana/.claude/worktrees/kg-join`.

Earlier traces (`trace-build25-screen.md`, `trace-due-steps.md`) are built on, not repeated.

---

## 0. Findings that touch all three cards

**F1. A project made with the default choices cannot take a file or a capture. This is a missing step on every card.**
- "New project" with no profile writes empty rules, which means the defaults (UI/screens/NewProject.tsx `newProjectRules`: "with nothing chosen the rules are the defaults ('')").
- The defaults are `identifiability.containsIdentifiable: true` and `consent.requireLegalBasis: true`, with `defaultLegalBasis: {}` (CORE/governance/schema.ts:238-239; the screen's own copy UI/screens/governanceModel.ts:105-106).
- The engine refuses the store: `if (s.identifiable && p.consent.requireLegalBasis && blank(s.legalBasis)) deny("Record a legal basis for identifiable data before storing it")` (CORE/governance/engine.ts:251-252).
- The basis for a file added from the person's disk is looked up under `consent.defaultLegalBasis["manual-upload"]` (LIB/import/common.ts:53, 95). The basis for a web capture is looked up under `["social-media"]` (LIB/capture/link-capture.ts:226, 515; LIB/capture/browser-capture.ts: `policy?.consent.defaultLegalBasis?.["social-media"]`).
- The earlier trace (`trace-due-steps.md` section 2) said the legal basis only matters when the GDPR profile is ticked. That is wrong: the rule is on by default, and the GDPR profile only keeps it on. The only screen field for a default basis is the web one (below); none exists for "manual-upload" (as that trace found).
- The real-shell test unticks the box for exactly this reason: `apps/desktop/e2e/desktop.e2e.ts:104-113` clicks "This project holds identifiable information about people" off before it attaches a file.
- **Simplest working choice for these three cards:** in the New project dialog, UNTICK "This project holds identifiable information about people" (UI/screens/NewProject.tsx:601), leave "Encrypt this project" TICKED, tick no profile. Encryption stays a free choice because the rules no longer force it (UI/screens/NewProject.tsx:607, 612: "Encryption is optional for these rules."), and it is ticked by default (`encryptChoice` true, earlier trace section 1). The project is then encrypted and not identifiable, so no legal basis is asked for.
- The cost: the project's sources are not "identifiable". That does not matter for these cards (no retention date is involved).
- NOT DETERMINED: what the drop zone's line "Not added: {reason}" says word for word when it is refused for this reason (shape from UI/screens/Library.tsx:128; the reason is the engine sentence above, not traced through attach.ts).

**F2. Where the library's folder path is shown (needed for the "hidden temporary folder" steps).**
- Only one place shows it: the screen **"Choose a library"** (UI/screens/LibraryChooser.tsx:278-291). Each library is a card with its name as a heading, the folder path under it (`<UserText>{l.lastKnownPaths[0]}</UserText>`, line 290), and an "Open" button.
- From the Library screen, the header button **"Switch library"** (UI/screens/Library.tsx:949) goes there. That button CLOSES the library first (`void api.libraries.close()`, UI/routes/library.tsx:205-208), which ends running jobs and locks the projects. Never press it during a test. Read the path before the test (or after), then press "Open" under the library to come back.
- The same screen has a typed field "Library folder" (LibraryChooser.tsx:336) that the person filled in when they made or opened the library.
- Not found: any "Show in Finder", "Reveal in Finder" or "Open folder" control or menu item. Searched `apps` and `packages` for these words and for `showItemInFolder` and `openPath`: no hit. The desktop shell's Rust code defines no menu items beyond Tauri's default (`apps/desktop/src-tauri/src/quit.rs` mentions only the default Quit item).
- The Library screen header shows only the library's NAME (Library.tsx:869 `{state.name ?? current.name}`), not its path.
- So the person finds the folder in Finder by the path from "Choose a library", then opens the hidden folder `.tmp` inside it (Command-Shift-Period shows hidden files; that is a macOS fact, not from this code). The library's own folder and its `.tmp` are real, per LIB/worker-client.ts:681-682 (`join(root, ".tmp", `worker-${id}`)`).

**F3. How "Lock project" and "Unlock" look (same for all cards).**
- **Lock:** button **"Lock project"** in the header row of the **Library screen** (UI/screens/Library.tsx:874-892). It is drawn only for a project that is encrypted and unlocked (`project?.encrypted && !locked`). It is not on the Transcript screen, the Governance screen or the Import wizard; the person must go to the Library screen first ("Back to library", UI/navigation.tsx:115-120, shown above the Transcript screen via UI/App.tsx:116).
- The press sends `POST /projects/{id}/lock` (api.projects.lock). The service answers at once: `void state.lockEncryptedNow(s, id, "lock"); … return { unlocked: false }` (SVC/routes/projects.ts:177-190, comment: "the answer does not wait", SVC/state.ts:2890-2893). There is no spinner and no confirmation sentence. The screen's answer to the person is that the sources list is replaced by a card headed **"{project name} is locked"** with the text "This project is encrypted. Enter its passphrase, or the recovery code you saved when it was created, to open it on this computer.", a field **"Passphrase or recovery code"** and a button **"Unlock"** (UI/screens/UnlockProject.tsx:49-56). The Lock button, "Import", "Capture from the web", "Find and acquire" and "Review queue" links disappear (Library.tsx:874-917).
- **What the lock does to the temporary folder, proved:** the route reaches `lockProject`, which aborts the project's lock stop synchronously (LIB/repo/projects.ts:645-648, before it returns). Each running worker job listens to it (`lockStop?.addEventListener("abort", onLock)`, LIB/worker-client.ts:711) and its `onLock` calls `holdPlace(tmp)` (worker-client.ts:683-688). `holdPlace` removes the folder with everything in it and writes an EMPTY FILE (0 bytes, mode 600) of the same name (LIB/tmp-registry.ts:34-46; its comment: "Synchronous on purpose: when `lockProject` has returned, nothing of the folder is left in the clear"). So by the time the screen shows "is locked", the unsealed working copy is gone and an empty file `worker-<job id>` stands in its place.
- **Unlock:** type the passphrase (or recovery code) in "Passphrase or recovery code" and press "Unlock". A wrong one says "That passphrase didn't unlock this project. Nothing was changed." (UnlockProject.tsx:14, 38). After a right one the card goes and the project's sources list is read again (Library.tsx:1211-1219). The route runs `state.afterUnlock(s, id)` (SVC/routes/projects.ts:171-175).
- `afterUnlock` (SVC/state.ts:2851-2865) calls `resumeProject(s, id, { workerJobs: true })`. That resumes the project's pending viewing copies (`proxyQueueFor(...).resumePending`, state.ts:2227), its pending text recognition (`ocrQueueFor(...).resumePending`, state.ts:2228) and its pending worker jobs, which include a cut transcription (`resumeWorkerJobs`, state.ts:2229, 2190-2215). It needs the media helper to be attached (`s.workerClient`) and the library to be read-write (state.ts:2226).

---

## 1. Card b24-1: lock an encrypted project during a transcription

Card steps: (1) Make an encrypted test project and add a recording of a few minutes. (2) Start the transcription and wait a few seconds. (3) Lock the project and note how long the lock takes to answer. (4) Look in the library's hidden temporary folder (Command-Shift-Period in Finder). (5) Unlock the project and wait for the transcription.

### Step by step

| Step | Verdict | Proof |
|---|---|---|
| 1 Make an encrypted test project | **Incomplete (F1).** "Make an encrypted project" is the right idea, but the default choices make an identifiable project that refuses the recording. The choices must be named. | Library screen button "New project" (Library.tsx:1021-1022), dialog "New project"; see F1 for the box to untick. Passphrase twice, "Create project", tick "I have saved the recovery code", "Done" (earlier trace, section 1). |
| 1 add a recording | **Missing the how.** Drop it on the drop zone (section "Attach files to {project name}": "Choose files…" in the app, or "Attach files…", type the full path, press "Attach"), or use "Import". Wait for "{file} — Added as a new source". Then the source must be opened to start the transcription (step 2). The drop zone does NOT transcribe. | earlier trace (due-steps section 3); UI/components/DropZone.tsx:149-166. |
| 2 Start the transcription | **Label missing from the card.** Click the recording's title in the sources list; on the source page press the link **"Play the recording and transcribe it"** (UI/components/TranscriptLink.tsx:34); the screen "Transcript" opens; in its section **"Transcribe again"** choose a "Speech model" and press **"Re-transcribe"** (TranscriptViewer.tsx:957-981). The button is off if the chosen model is shown as not installed. Alternative: the Import wizard's box "Transcribe audio and video" (off by default, StepOptions.tsx:94-95) starts it after import, but then the person is not on a screen that shows it. | earlier traces. "Wait a few seconds" is right: the screen shows "Transcribing with the {model} model. This can take several minutes. You can leave this screen: …" and a bar (TranscriptViewer.tsx:994) with the button "Stop transcribing". |
| 3 Lock the project | **Correct, but the control is on another screen, and the card does not say how to get there.** Press "Back to library" (top of the Transcript screen), then "Lock project" (Library.tsx:891). The lock answers at once (F3). The screen shows the card "{project name} is locked". "How long the lock takes" can only be judged by how soon that card appears; there is no other signal. | F3. |
| 4 Look in the temporary folder | **Correct, with the path problem (F2) and a more exact picture.** Right after the lock: no folder `worker-<job id>`; an empty file with that name (0 bytes). Nothing else for a transcription. If the person looks before the media helper has stopped the job (up to a few seconds; section 1.3) the empty file is still there; it is removed when the helper reports the job stopped (LIB/worker-client.ts:1005 `releasePlace`) or at the next start's sweep. | tmp-registry.ts:34-46; worker-client.ts:682-688, 857-868. |
| 5 Unlock and wait | **Correct in substance; two things missing**: the person must type the passphrase; and the transcript is not shown on the Library screen: they must go to the Transcript screen to see it (section 1.4). | UnlockProject.tsx; SVC/routes/projects.ts:171-175. |

### 1.1 Can the person see the sentence "The project was locked before the transcription could finish, so nothing was saved. It runs again when the project is unlocked." while the project is locked? NO.

- The sentence is the `message` of the job's error (SVC/transcriptions.ts:46, `const LOCKED = { code: "PROJECT_LOCKED", message: "The project was locked before …" }`). The Transcript screen draws it in the sentence under the button, inside the section "Transcribe again", when `lockWaiting(job)` is true (TranscriptViewer.tsx:139, 989-990). The drawn text is `{job.error?.message} Re-transcribe is off for this source until then.`
- That section exists only when the screen is NOT in its own locked state: `{!locked && source && (…)` (TranscriptViewer.tsx:957). The viewer's `locked` becomes true at the first read the service refuses (`sawLocked`, lines 246-250).
- The service refuses a locked project's job: `GET /projects/:id/sources/:sid/transcription` throws `ProjectLockedError` when the project is locked, with the comment "nothing of a locked project is shown" (SVC/routes/transcription.ts:91-96 area: `if (!s.repo.isUnlocked(projectId)) throw new ProjectLockedError(projectId)`). The event the service sends for a job of a locked project carries no job at all, only "that the job left the jobs indicator" (SVC/transcriptions.ts:477-490 `send`, `endForgotten` 466-469); the open viewer answers it by reading the job again (TranscriptViewer.tsx:581), which is refused, so it shows its locked state.
- What a Transcript screen shows while the project is locked is the red sentence **"This project is locked, so its transcript and recording are not shown. Unlock it in the library, then choose Try again."** (TranscriptViewer.tsx:70, 702-707) with a button **"Try again"** (line 720), and no "Transcribe again" section, no job, no transcript.
- Can the person even reach a Transcript screen while locked? The only link to it is on the source page (TranscriptLink), and the locked Library has no sources list or open source (`forgetDecrypted`, Library.tsx:335-346). Only the browser-style "back" would return to the Transcript address; whether the Mac app's window offers a back control is NOT DETERMINED (the shell defines no menu or button for it; I found no "Back" in `apps/desktop/src-tauri/src`; the app itself uses the browser history, UI/navigation.tsx:100-105).
- **When the sentence CAN be seen:** only AFTER the unlock, on a Transcript screen that reads the job before the service has taken the cut job up again. The journal's record is "cancelled, PROJECT_LOCKED" (SVC/transcriptions.ts:88, `fromRecord`), which is drawn as the sentence and keeps "Re-transcribe" off. In a normal case the rerun takes over within moments (1.2), so the sentence is a short-lived view. It stays on screen for longer only when the rerun cannot start (media helper not running, or the speech model not usable); then it stays until that is fixed, because the record stays pending.
- So the card's "While the project is locked, the job shows …" is **WRONG**. Corrected: while locked, the Transcript screen (if reached at all) says the project is locked and shows no job. The job sentence is not a lock-time check.

### 1.2 After the unlock: does the transcription start again by itself? YES (proved), with one delay and one condition.

- Trigger: `POST /projects/{id}/unlock` → `state.afterUnlock` → `resumeProject(..., { workerJobs: true })` → `resumeWorkerJobs(s, projectId)` → `client.resumePending(projectId, { prepare: (rec) => this.transcriptions.rerun(s, rec) })` (SVC/state.ts:2851-2853, 2229, 2190-2215).
- A transcription cut by a lock is kept in the job journal as pending (a cancelled-by-lock job with a finish step is resubmitted: LIB/job-journal.ts:478-481 `isPending`; LIB/worker-client.ts:949-958 `cancelForLock` "keeps its job, to run at the next unlock (R142) only when it has a finish step"; the transcription has one). `rerun` registers it as a live job and publishes it (SVC/transcriptions.ts:188-217, 361-376 `track`).
- It reuses the SAME job id, so the folder name `worker-<job id>` is used again.
- **Delay:** if the media helper has not yet said the old job stopped, the name is still held and the rerun is passed over (`if (heldTemp.has(`worker-${id}`)) throw … "ALREADY_RUNNING"`, worker-client.ts:566); it is offered again when the helper has reported it stopped (`reofferIfFree`, worker-client.ts:390-398, polled every 1 s, LOCK_TAIL_POLL_MS, line 266). So an unlock in the first second or two may start the run a moment later.
- **Condition:** the media helper must be running and the speech model usable. If not, the job stays pending (the "It runs again when the project is unlocked" sentence stays on the Transcript screen).
- **What the temporary folder looks like after the unlock:** the folder `worker-<job id>` is back, as a real folder, with `in/<the recording, unsealed>` and `out/` while the job runs again (worker-client.ts:709-724: for an encrypted input the helper is given a decrypted copy under `in`). **This is by design and is not a failure.** The card's "no folder with your recording" applies to the time the project is LOCKED. A person who looks again after the unlock will see the recording in `worker-<id>/in/` while it runs again, and must not take that for a fault. (The folder is removed again when the job ends.)

### 1.3 Where the person sees it running and finished, after the unlock

- Transcript screen (reached from the Library: click the recording's title; the link now reads "Play the recording and transcribe it" if no transcript exists yet, "Open the transcript" if one does): section "Transcribe again" shows the running sentence "Transcribing with the {model} model. This can take several minutes. You can leave this screen: the transcription goes on, and the new version will appear under Version. Re-transcribe is off for this source until it finishes." with the bar and "Stop transcribing" (TranscriptViewer.tsx:993-1007). If the screen was left on its locked card, press **"Try again"** (line 720) to read again (it re-reads the job, source and versions: lines 711-717).
- A job the app has held back (as after a restart or while it is "still finishing after the project was locked") may show instead: "The transcription with the {model} model is not running in this session of the app: it was interrupted, or it is still finishing after the project was locked. It runs again, or finishes, by itself, and the new version will appear under Version. Re-transcribe is off for this source until then." (TranscriptViewer.tsx:991-992, `job.waiting`).
- Library screen header, "Background jobs" area: "Transcribing recordings {n}/100" while it runs, only on the Library screen (earlier trace section 1).
- Finished: the Transcript screen, if it saw the job queued or running, says **"The new transcript is ready{ (N segments are flagged for review)}. It is shown below."** (TranscriptViewer.tsx:619-622), and the "Version" drop-down lists the new version (a line like "{who}, {date}…", versionLabel line 99-101). If the person was not on that screen, the version is simply listed under "Version" when they open it. Until then "No transcript yet" (line 781).
- NOT DETERMINED: how long a real run takes; depends on the recording and the model. Not provable from code.

### CORRECTED CARD b24-1

Before you start: in the Library screen note the library folder's path. Press "Switch library" ONLY when no job is running (it closes the library); on "Choose a library" the path is under the library's name; press "Open" to return. Or note the path you typed when you made the library.

1. Library screen: press **New project**. Type a name in "Project name". Leave all four boxes (University IRB, GDPR, HIPAA, Funder DMP) unticked. **Untick "This project holds identifiable information about people".** Leave **"Encrypt this project"** ticked. Type the same passphrase in "Passphrase" and "Passphrase again". Press "Create project". Tick "I have saved the recovery code", press "Done". (Reason: with that box ticked the project refuses the recording: "Record a legal basis for identifiable data before storing it".)
2. Add a recording of a few minutes: drop it on the box "Attach files to {project name}", or press "Attach files…", type its full path, press "Attach". Wait for "{file name} — Added as a new source".
3. Click the recording's title in the list of sources. On the source page press **"Play the recording and transcribe it"**. On the screen "Transcript", in the section "Transcribe again", press **"Re-transcribe"** (it is off if the chosen "Speech model" is not installed; install it from "Optional tools" first). Wait until the section says "Transcribing with the … model. This can take several minutes…" and the bar moves (a few seconds is enough).
4. Press **"Back to library"** (top of the screen). Press **"Lock project"**. You should see at once: the sources list is replaced by a card "{project name} is locked" with "Passphrase or recovery code" and "Unlock". The "Lock project" button is gone. (The service answers at once; the page does nothing else to tell you.)
5. In Finder open the library folder, then the hidden folder `.tmp` (Command-Shift-Period). You should see NO folder `worker-…` that holds your recording or text. You may see an EMPTY FILE named `worker-<long id>` (0 bytes); it goes by itself within a few seconds once the media helper has stopped. Wrong would be: a folder named `worker-…` with a folder `in` inside, or any file with your recording's name.
6. While locked there is nothing on screen to read about the transcription. (If you reach the Transcript screen by going back, it will say "This project is locked, so its transcript and recording are not shown. Unlock it in the library, then choose Try again." This is right.)
7. In the Library screen type the passphrase in "Passphrase or recovery code" and press **"Unlock"**. The sources list comes back. The transcription starts again BY ITSELF (it needs the media helper and the speech model; if it does not start, say so). Do not press "Re-transcribe" (it is off while the job waits).
8. Click the recording's title, then the link under it ("Play the recording and transcribe it"). On the Transcript screen, section "Transcribe again": you should see "Transcribing with the … model…" again, or for a moment "The project was locked before the transcription could finish, so nothing was saved. It runs again when the project is unlocked. Re-transcribe is off for this source until then." If the screen shows its "locked" card, press "Try again". When it ends the screen says "The new transcript is ready … It is shown below." (if you watched it run) and the new version is listed under "Version".
9. If you look in `.tmp` again while it runs, a folder `worker-<same id>` with `in` (your recording) is back. That is normal while the job runs; it is removed when the job ends.

### What a person cannot see by hand (b24-1)

- The job sentence while the project is locked (no screen shows it then; the service refuses to say anything of a locked project's job).
- The moment the old media-helper job really stops (only the empty file's disappearance hints at it).
- That the rerun is a second run of the same job (the screen shows one job; the earlier cut run leaves no record on screen).
- That nothing was saved from the cut run (the Transcript screen's "Version" list shows only what is stored).
- Whether the lock waited on anything: the page only shows the card.

---

## 2. Card b24-2: lock during a scan reading or a video's viewing copy

Card steps: (1) Make an encrypted test project and add a scanned PDF, or a video. (2) Start the scan reading (OCR) of the PDF, or the viewing copy of the video. (3) Wait a few seconds, then lock the project. (4) Look in the hidden temporary folder. (5) Unlock the project and wait.

### The key finding: neither can be "started" by the person on any screen

- **OCR:** there is no OCR button on any screen. The UI never calls the service's OCR route (`POST /projects/:id/sources/:sid/ocr` exists, SVC/routes/sources.ts:394-401, but a search of `packages/ui/src` finds no call to it; the only OCR control is the import option). The reading is queued when a PDF is brought in through the **Import wizard** with the box **"OCR scanned PDFs"** ticked (legend "After import", UI/screens/import/StepOptions.tsx:88-91; default ticked, `ocr: true`, line 18). The queue is filled only for a PDF whose first page has fewer than 50 non-space characters (`out.needsOcr = … < OCR_THRESHOLD_CHARS`, LIB/extract/pdf.ts:186; OCR_THRESHOLD_CHARS = 50, LIB/extract/types.ts:6; used LIB/import/bulk/run.ts:2208, 2286). **The drop zone ("Attach files…") never queues OCR** (no OCR code in LIB/import/attach.ts except a comment at line 427-430 about a queue given to the bulk import).
- **Viewing copy:** there is no button either. A viewing copy of a video is queued only (a) when the video "may carry a location", meaning GPS data was found or its details could not be read (`mayHaveLocation`, LIB/import/resolve.ts:707-710), and the project's location rule is not "keep" (the default is "coarsen", CORE/governance/schema.ts:243; LIB/import/attach.ts:338, 344-348), or (b) for EVERY photo and video brought in through the Import wizard choice **"Camera or phone folder"** (`viewingProxies: true`, LIB/import/device.ts:317; used LIB/import/bulk/run.ts:1863, plan `all`, LIB/import/proxies.ts:61-75).
- So **"Start the viewing copy of the video" is not a step the person performs.** A plain video dropped on the drop zone that carries no GPS gets NO viewing copy at all.

### Step by step

| Step | Verdict | Proof |
|---|---|---|
| 1 add a scanned PDF, or a video | **Incomplete.** For a PDF: it must be a scan with no text on the first page (fewer than 50 characters), and must go in through "Import" (not the drop zone). For a video: it must go through "Import" → "Camera or phone folder", or carry GPS data. The project must be made as in F1. The wizard takes a FOLDER (no single-file choice; earlier trace section 3B). | StepSource.tsx:33, 36-44, 249 ("Camera or phone folder"); StepOptions.tsx; F1. |
| 2 Start the scan reading / viewing copy | **WRONG as written: there is nothing to start.** It starts by itself after the import finishes, in the background. | LIB/import/bulk/run.ts:2208-2210, 2286, 2396-2405 (`ocr()` queues; the queue then runs by itself, LIB/import/ocr.ts:99-117 `enqueueMany`, the last lines start `runSource`). |
| 3 Wait a few seconds, then lock | **Misleading:** the person cannot see that a reading is running (below). A short PDF may be finished before the lock. | 2.1. |
| 4 Look in the temporary folder | **Correct, with the names.** See 2.3. | LIB/import/ocr.ts:240-244; LIB/import/proxies.ts:318-320. |
| 5 Unlock and wait | **Right in substance** (the work comes back by itself); "comes back the way it did before" is vague: see 2.4. | SVC/state.ts:2227-2228; ocr.ts:119-125. |

### 2.1 How can a person know one is running at the moment they lock? Only one indirect sign.

- No running indicator: the Library header label "Recognising text" / "Making viewing copies" is never drawn for these jobs because their events carry no `done`/`total` (earlier trace sections 7, 8; UI/screens/Library.tsx:451).
- The one sign, proved: the source's page lists a job for as long as it is queued OR running, in the section **"Viewing copies and text recognition"** (SourceDetail.tsx:697-698):
  - scan reading: **"Text recognition of {file name} has not run yet. It runs in the background; if the media helper is not running, it waits until it is running."** (SourceDetail.tsx:753)
  - viewing copy: **"The viewing copy of {file name} has not been made yet. It is made in the background; if the media helper is not running, it waits until it is running."** (SourceDetail.tsx:767)
- Why that line means "not finished": the entry is recorded in the source's file when the original is stored, and it is removed in the SAME governed change that records the result (LIB/import/ocr.ts header lines 1-10: "records the text it produced as a derived asset … in the change that removes the job"; LIB/import/proxies.ts header lines 18-21). While the work runs the entry is still there.
- The panel reads the source only when opened (or when the Library's refresh counter changes; an OCR or proxy event does not change it: Library.tsx:449-466 only handles `done`/`total` numbers). So the person must close and reopen the source (click its title in the list again) to see the current state.
- The best a person can do, therefore: import a LONG scan (many pages, so the reading takes a while; NOT DETERMINED how long, depends on the OCR tool and the Mac), open the source right after "Start import" finishes, see the line "Text recognition of … has not run yet…", and press "Lock project" straight away. If the line is already gone and a line for the text file shows under "Files" (a kind "ocr-text" line, SourceDetail.tsx:719-730 lists every file with its kind), the reading was finished before the lock and the test proves nothing.
- Prerequisites the card does not name: the media helper must be running and the OCR tool installed. If OCR is not installed the source shows "This source's scanned pages have not been read: text recognition (OCR) is not installed on this computer." with a link (UI/components/MissingToolNotice.tsx:131-133), and nothing runs. For a viewing copy the note is the equivalent for video tools.

### 2.2 What does a lock do to a running scan reading or viewing copy (code, not screen)

- The job runs in the media helper through the worker client, with its own work folder `worker-<job id>` (decrypted copy of the PDF/video in `in/`, output in `out/`; LIB/worker-client.ts:709-727). The lock removes it at once and puts the empty file (F3).
- The reading ends as "cancelled by the lock" and the queue does NOT record a failure: `if (held.signal.aborted || err instanceof WorkerUnavailableError || err instanceof ProjectLockedError) return { …, code: "PENDING" }` (LIB/import/ocr.ts:288), and "PENDING" is never recorded as a failure (ocr.ts:234 comment; 23 `FINAL_CODES`; 200 `if (!r.ok && r.code !== "PENDING" && …) recordFailure`). The viewing copy is the same (LIB/import/proxies.ts:383, `isLockedRefusal(err)` → "PENDING"; not recorded, line 275 `if (r.code !== "PENDING") this.results.push(r)`).
- The job's entry stays in the source's file, so no "Try again" is needed.

### 2.3 The temporary folder for these jobs (names)

- Three names can appear under `<library>/.tmp/`:
  - `worker-<job id>`: the media helper's work folder (plain decrypted copy in `in/` while running). At the lock it becomes the empty file of the same name (F3).
  - `worker-ocr-<uuid>` (a scan reading) or `worker-proxy-<uuid>` (a viewing copy): the queue's own empty output folder (LIB/import/ocr.ts:240-244, `worker-ocr-${randomUUID()}`; LIB/import/proxies.ts:318-320, `worker-proxy-${randomUUID()}`). It holds only what the job has published, which is sealed in an encrypted project, and it is empty until the job ends. It is removed by the queue when the job's call ends (`finally`, ocr.ts:297, proxies.ts:395 `fsp.rm(work …)`). The lock waits up to 2 s for the media helper to confirm before the call ends (LOCK_CANCEL_BOUND_MS = 2000, worker-client.ts:257-261), so an EMPTY folder `worker-ocr-…` or `worker-proxy-…` may still be seen for about two seconds after the lock. It holds no file of yours.
- The card says "an empty file named like a work folder may remain": right for `worker-<id>`; add: an empty FOLDER named `worker-ocr-…` / `worker-proxy-…` may remain for a moment.
- Wrong would be, as the card says: any folder holding your PDF/video or text.

### 2.4 What "comes back the way it did before" means on screen after the unlock

- Does a scan reading cut by the lock run again BY ITSELF after the unlock? **YES.** The unlock route calls `afterUnlock` → `resumeProject` → `ocrQueueFor(s.repo).resumePending(projectId)` (SVC/state.ts:2227-2228), which runs every pending, not failed, entry of the project (LIB/import/ocr.ts:119-125, 189-191 `if (job.failed) continue`). The same for viewing copies: `proxyQueueFor(…).resumePending` (proxies.ts:223). "Try again" is only for an entry recorded as FAILED (SourceDetail.tsx:704-707 draws it only `anyFailed`); a lock does not make one.
- Conditions: media helper attached, library read-write (state.ts:2226).
- What the person sees: after "Unlock" the project's list returns and the open source panel is gone (`forgetDecrypted`). Click the source's title. The section "Viewing copies and text recognition" shows the same line as before ("Text recognition of … has not run yet…" / "The viewing copy of … has not been made yet…") while the work runs again, and the section disappears when it is done; then a new line under **"Files"** shows the result: for a scan reading a derived file of kind "ocr-text" (e.g. "{name} ocr-text · {size} · encrypted"), for a video's viewing copy a file of kind "proxy" (`kind: "proxy"`, LIB/import/proxies.ts:360-362); a photo's viewing copy also appears under "Pictures" captioned "Viewing copy: {name}" (SourceDetail.tsx:171, 180; a video's MP4 is not a picture). To see the change the person must reopen the source (the panel does not refresh itself, 2.1).
- The first run's folders are replaced by new names: a rerun uses a NEW random `worker-ocr-…` / `worker-proxy-…` folder and a new media-helper job id (ocr.ts:240, `submit` without a fixed id), so only the unlock's own new `worker-<new id>/in/…` will show while it runs, which is normal.

### CORRECTED CARD b24-2

Needs: the media helper running; the OCR tool installed (Optional tools) for a scanned PDF, or the video tools for a video.

1. Make the test project as in b24-1 step 1 (untick "This project holds identifiable information about people", keep "Encrypt this project" ticked, no profile). Note the library folder path (see b24-1, "Before you start").
2. Put the scanned PDF (a LONG scan with no text, many pages) alone in a folder; or a video in a folder. In the Library screen press **"Import"** (header link). Step "Source": choose "Folder" (for the PDF) or **"Camera or phone folder"** (for the video, which makes a viewing copy of every video), type or choose the folder's full path, press "Scan", then "Next" through the steps. Step "Options": for the PDF make sure **"OCR scanned PDFs"** (under "After import") is ticked (it is by default). Press **"Start import"**. Nothing is started by you after this: the reading or the copy begins by itself in the background.
3. Go back to the Library screen. Click the source's title. Under **"Viewing copies and text recognition"** you should see "Text recognition of {file} has not run yet…" (or "The viewing copy of {file} has not been made yet…"). That line is shown for as long as the work is not finished; it is the only sign that something is running. If it is not there and a "Files" line shows an ocr-text/proxy file, the work already finished: use a longer file.
4. While that line is on screen, press **"Lock project"**. You should see the "{project name} is locked" card at once.
5. In Finder open `<library>/.tmp` (Command-Shift-Period). You should see no folder that holds your file or its text. An empty file `worker-<id>` and, for about two seconds, an empty folder `worker-ocr-…` or `worker-proxy-…` may be there.
6. Type the passphrase and press **"Unlock"**. The work starts again by itself (no button). Click the source's title again; the same line shows while it works. When it is done the section disappears and the "Files" list gains an ocr-text (or proxy) file. Reopen the source (click its title again) to see it: the panel does not update itself.
7. (If the line "Text recognition of … did not finish: …" ever shows, with "Try again", something other than the lock went wrong.)

### What a person cannot see by hand (b24-2)

- Whether a reading or copy is running now (no indicator; only the "has not run yet" line, read when the source is opened).
- Whether the reading was cut by the lock or had already finished.
- That it ran twice.
- Any project-wide list of such jobs (none exists, earlier trace section 7).
- How long a reading or copy takes (NOT DETERMINED).
- NOT DETERMINED: whether the Import wizard accepts "Camera or phone folder" with "No session" (the drop-down offers "No session", StepSource.tsx:253-256) and with no participants for a bare test; not traced further.

---

## 3. Card b24-5: save a page with a video post into an encrypted project

Card steps: (1) Make an encrypted test project. (2) With the browser extension, save a page that has a video post into it. This takes minutes. (3) While it runs, open the library's hidden temporary folder. (4) If a file of the capture is there, try to open it.

### Step by step

| Step | Verdict | Proof |
|---|---|---|
| 1 Make an encrypted test project | **Incomplete: the project must also allow the extension and the downloader, and not need a legal basis.** A default project is not even listed in the extension. | below |
| 2 With the browser extension, save a page that has a video post | **Missing the whole setup**: installing, pairing, the project's rules, the tick box, the kind of page. | below |
| 3 While it runs, open the temporary folder | **Correct idea; the picture is more complicated** (three folders, one of them unsealed). | 3.3 |
| 4 If a file is there, try to open it | **Expected result is partly WRONG.** The page's own files are sealed; the video being downloaded is not. | 3.3 |

### 3.1 What must be true before the extension can save into the project

1. **The project must allow "Browser capture".** The extension's project picker lists only projects whose rules include the capture method `browser_capture` (EXT/popup/Popup.tsx:165 `all.filter(p => p.captureMethods.includes("browser_capture"))`; the list comes from SVC/routes/projects.ts:117-128). **The default rules do NOT include it**: `captureMethods: ["manual_upload", "zotero_import", "refman_import", "calibre_import", "device_import"]` (CORE/governance/schema.ts:244; UI/screens/governanceModel.ts:107). A fresh project is therefore NOT listed, and the popup says: **"No project allows browser capture. Allow it in a project's rules in the desktop app."** (Popup.tsx:541).
   - Where to allow it: Library screen, link **"Governance and records"** (Library.tsx:924) → screen "Governance" → card **"Capture methods"** → group "How sources may come in from the web" → tick box **"Browser capture: pages and posts saved with the browser extension"** (UI/screens/GovernanceSettings.tsx:860-870; label UI/screens/governanceModel.ts:43). Then **"Save changes"** (GovernanceSettings.tsx:543). Adding a method counts as loosening, so a dialog **"Record a reason"** asks for a "Reason" and "Approved by", with buttons "Record reason" and "Cancel" (UI/components/ReasonDialog.tsx:89, 112; looser test for lists: governanceModel.ts:`isLooser` "allowing more is looser"). NOT DETERMINED: whether the reason dialog really appears for this tick on the first save (the rule reads as yes: a list with an added item; I did not trace `save` for the "captureMethods" path).
2. **For the video to be downloaded the rules must also allow "Downloader"**: tick box **"Downloader: videos and posts saved from their links on the Capture screen"** (governanceModel.ts:44) in the same group. Without it the extension's tick box "Also download media with the downloader" is greyed and unticked, and the popup says "This project's rules do not allow the downloader, so media downloads and profile capture are off." (Popup.tsx:565).
3. **No legal basis problem** (F1): either make the project not identifiable (recommended, F1) or set the field **"Default legal basis for captures from the web (recorded with each capture that gives none)"** in the same card (GovernanceSettings.tsx:876-878; it also asks for a reason: "Setting or changing it loosens the rules, so it asks for a reason."). The screen says it itself under "What a capture from the web also needs before it will run:": "A legal basis, because this project holds identifiable data and its rules require one. The Capture screen asks for it with each capture; the browser extension cannot, so its captures are refused until a default legal basis is set below." (UI/screens/governanceModel.ts:279-283). With the default rules ticked identifiable, the extension's capture is refused until that field is filled.
4. **Library open, writable and the project unlocked:** the service's capture route needs a writable library (`state.requireWritable()`, SVC/routes/capture.ts:413) and, for an encrypted project, its key: `projectDataKey` throws "locked" before anything is written (LIB/capture/browser-capture.ts:151-152 comment, 157). A locked project's refusal is the service's sentence "This project is locked. Its passphrase is needed." (SVC/errors.ts:143), which the popup shows as its status text (EXT/background.ts:98-103 `errorText`).
5. **The optional tool "Video downloader (yt-dlp)"** (screen "Optional tools", Library header link) must be installed for a video to be saved (UI/screens/Capture.tsx:207: "yt-dlp (video downloader) … Not installed. Install it from the Optional tools screen."). Without it the capture falls back (3.2).
6. **The extension installed in Chrome/Edge/Firefox and paired.** In the app: Library header link **"Browser extension"** (Library.tsx:934) → button **"Show a pairing code"** (UI/screens/ExtensionPairing.tsx:544) shows a port and a 6-digit code. In the browser: install per `apps/browser-extension/README.md` ("Load unpacked" a folder holding manifest.json), click the toolbar button, and in the popup headed **"Pair with the desktop app"** type "Port" and "Pairing code", press **"Pair"** (EXT/popup/Popup.tsx:419-440). The popup then says "Pairing done. Choose a project below." (Popup.tsx:329) and shows "Paired with the desktop app (port N)."

### 3.2 How the extension saves, and what a "video post" is

- Popup (EXT/popup/Popup.tsx:556-570): drop-down **"Project"** (only projects that allow browser capture), tick box **"Also download media with the downloader"**, buttons **"Capture this page"** and "Capture profile as I scroll". Press "Capture this page" on the page's own tab; the status line shows "Capturing… keep this tab in front until it finishes." (Popup.tsx:568). The person must keep that tab in front: the screenshot stops if another tab comes to the front (EXT/background.ts:`The capture stopped because another tab was brought to the front`).
- Whether the download is part of saving the page is decided in the popup's tick box, **ticked by default**: `readAlsoDownload` returns true unless the person stored false (EXT/popup/Popup.tsx:61-69); the value sent is `alsoDownload && downloaderAllowed` (Popup.tsx:568). So with a project that allows the downloader, saving a page ALSO asks the app to download the media (EXT/background.ts:130-146; `POST /capture/browser` with `alsoDownload`, SVC/routes/capture.ts:412-440).
- What counts as a "video post": the app downloads only for addresses it recognises as YouTube (`youtube.com`, `youtu.be`, `youtube-nocookie.com`), Instagram (`instagram.com`) or TikTok (`tiktok.com`, `vm.tiktok.com`, `vt.tiktok.com`) (CORE/capture/platforms.ts:292-294). For any other site the download answers "UNSUPPORTED_URL" (LIB/capture/link-capture.ts:`if (c.platform === "other") return failed(url, "UNSUPPORTED_URL")`) and the page is saved as its own source with NO video, in seconds. A profile or channel page (a "collection link") starts a profile capture instead of one video (link-capture.ts:`isCollectionLink`). So the page must be one post's own page, e.g. a single YouTube watch page.
- NOT DETERMINED: which exact post pages each platform's address rules call a single post (platforms.ts functions `youtube`, `instagram`, `tiktok` not read in full); and whether a given video downloads at all (depends on the platform and the tool; not provable here).
- The request is one long call: the page's files are written first, then the video download runs inside the same request (LIB/capture/browser-capture.ts:`download = await opts.linkCapture.captureUrl(...)`, inside the `try` that holds the page's work folder), then the page joins the downloaded source. "This takes minutes" is right and the popup shows only "Capturing…" until the answer. A closed popup does not show the later status; the capture continues in the extension's background (EXT/background.ts:112-155 runs in the background script). NOT DETERMINED: whether the browser keeps that background script alive for minutes.
- The result sentence: "Captured: saved to your library." or "Captured: added to the downloaded source." (EXT/background.ts:153), plus notes (e.g. the screenshot limits).

### 3.3 Which files lie under `<library>/.tmp/` during the capture, and are they sealed?

During a capture with the download (a video post, tool installed, rules allow):

| Name under `.tmp/` | Made by | Holds | Sealed in an encrypted project? | Proof |
|---|---|---|---|---|
| `capture-<uuid>/` (call it A) | the page save | `screenshot.png`, `page.html` | **YES, sealed with the project's key**: written through `encryptBytes` when there is a key (`put`), mode 600. Opening them gives unreadable bytes. They are written BEFORE the download starts and stay until the whole capture ends. | LIB/capture/browser-capture.ts:147-170 (name line 147, `put` 156-166, files 168-179), `finally` removes the folder (line ~272) |
| `capture-<uuid>/` (B, a second one) | the downloader (link capture) | initially empty; at the end the downloaded video, the details file (`snapshot.platform-metadata.json`) and so on, published sealed by the worker client | **YES once published** (`publish` encrypts every file when there is a key); the JSON files it writes itself are sealed too (`writeSnapshot`, link-capture.ts:340-352). | LIB/capture/link-capture.ts:344-362 (`makeWork`), 504 (`result = await download(...)`), 560-565 `writeSnapshot`; LIB/worker-client.ts:1304-1316 `publish` |
| `worker-<uuid>/` | the media helper's job "capture.download" | `out/…`: what the downloader writes while it runs: the video (or its unfinished `.part`/fragment files), its details file, thumbnails | **NO. These are PLAIN while the download runs.** The helper is a separate program that writes into `out/`; the client seals the files only AFTER the job ends, when it publishes them into folder B (`publish(outDir, finalBase, dataKey, …)`, worker-client.ts:809, 1304-1316; `DIR_OUTPUTS` includes "capture.download", worker-client.ts:63, 728-731). The folder is removed at the job's end (worker-client.ts:857-868). | worker-client.ts as listed |

- **So the card's expected result is right for the page's own files (A) and wrong for the video.** A person who opens `worker-<id>/out/<video file>` while it downloads can find a playable video, not unreadable characters. That is the design (the same as the transcription's working copy), not a leak, but the card says "Wrong would be: you can read the page or see the picture". A video in `worker-…/out` is neither, so the person could call it either way. The card must say which folder to open and what to expect there.
- The card also says "A file of the capture may be there. If you can open it, you see only unreadable characters": the files of A (`screenshot.png`, `page.html`) are what the person should open; macOS will say they cannot be opened or show nothing readable (a PNG viewer will refuse them). A text editor shows unreadable characters. Whether the Mac's preview shows a broken picture or an error: NOT DETERMINED (OS behaviour).
- Timing: A exists for the whole capture. B and `worker-<id>` exist while the download runs, which is "minutes". For a page with no recognised video the capture is over in seconds and only A exists, briefly: the person has little time.
- If the person ALSO has "automatic transcription" on (Governance, "Transcribe captured audio and video automatically"), a transcription follows the download (`transcribe: "project-default"`, browser-capture.ts), which adds the `worker-<id>/in/` unsealed copy of the video as in b24-1. NOT DETERMINED: whether that switch is on by default (not read).
- Nothing in the app shows the `.tmp` path (F2).

### CORRECTED CARD b24-5

Needs: the extension installed and paired; the media helper running; the "Video downloader (yt-dlp)" tool installed.

1. Make the test project as in b24-1 step 1 (untick "This project holds identifiable information about people", keep "Encrypt this project" ticked, no profile).
2. Library screen: link **"Governance and records"**. In the card **"Capture methods"**, group "How sources may come in from the web", tick **"Browser capture: pages and posts saved with the browser extension"** AND **"Downloader: videos and posts saved from their links on the Capture screen"**. Press **"Save changes"**. If the box "Record a reason" opens, type a reason and "Approved by", press "Record reason". Wait for "Saved." Press "Back to library".
3. Library screen: link **"Browser extension"** → press **"Show a pairing code"**. In the browser, press the extension's toolbar button; in "Pair with the desktop app" type the port and the code, press "Pair". You should see "Paired with the desktop app (port …)."
4. Make sure the project is unlocked (the Library shows its sources, not the card "is locked"). Open a page that is ONE video post on YouTube, Instagram or TikTok in the browser (an ordinary page is saved in seconds with no video).
5. Press the extension's toolbar button. In the popup choose the test project under "Project". Leave **"Also download media with the downloader"** ticked (it is ticked by default). Press **"Capture this page"** and keep that tab in front. You should see "Capturing… keep this tab in front until it finishes." This takes minutes.
6. While it runs, in Finder open `<library>/.tmp` (Command-Shift-Period). You should see: a folder `capture-<long id>` holding `screenshot.png` and `page.html`; possibly a second `capture-…` folder; and a folder `worker-<long id>` with a folder `out` where the video is being written.
7. Try to open `screenshot.png` and `page.html` from the first `capture-…` folder: they must be unreadable (not a picture, not text). Expected and normal: the video file inside `worker-…/out` MAY play; it is the helper's working file for the running download and is removed when the download ends. (Wrong would be: `screenshot.png` or `page.html` showing a picture or readable text.)
8. When the popup says "Captured: …", look in `.tmp` again: all the `capture-…` and `worker-…` folders should be gone. The source is in the project's list.

### What a person cannot see by hand (b24-5)

- Which step of the capture the app is in (the popup says only "Capturing…").
- Whether the video is being downloaded at all until the end (no progress is shown in the popup; the app's Capture screen has its own list but this call is not a queued capture and shows nothing there: NOT DETERMINED whether it appears).
- The names of the folders by any screen (Finder only).
- Whether the files in the page's `capture-…` folder are sealed other than by trying to open them (the screen offers no check of it).
- Whether the video's partial file in `worker-…/out` is readable without opening it.

---

## NOT DETERMINED (all)

- Whether the Mac app's window has a "back" control to return to the Transcript address while locked (b24-1).
- The exact refusal words shown by the drop zone for a default (identifiable) project (F1).
- How long a transcription, scan reading or viewing copy takes; whether a short PDF finishes before a lock.
- Whether the Import wizard accepts "Camera or phone folder" with "No session" and no participants.
- Whether "Record a reason" appears when ticking "Browser capture" (rule reads yes; `save` not traced).
- Whether "Transcribe captured audio and video automatically" is on by default.
- Which pages YouTube/Instagram/TikTok are treated as a single post by the address rules.
- Whether the browser keeps the extension's background alive for the minutes a capture with a download takes.
- How macOS shows a sealed `.png`/`.html` in Preview.
