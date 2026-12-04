# Trace: what a person sees when a destruction ends a running transcription (build 25, branch r25-join)

Checkout read: `/home/user/AlexandrineOxiana/.claude/worktrees/kg-join`. Read-only trace; nothing was run or changed.
Abbreviations for paths: UI = `packages/ui/src`, SVC = `apps/library-service/src`, LIB = `packages/library/src`, SH = `packages/shared/src`.

---

## 1. Starting a transcription, and where it can be seen running

Ways to start one (each proved from the component):

- **Source page (Library, open a source), then the transcript viewer.** The source's details show a link. With no transcript yet it reads "Play the recording and transcribe it"; with a transcript it reads "Open the transcript" (UI/components/TranscriptLink.tsx:34, placed at UI/screens/SourceDetail.tsx:537). It opens the screen "Transcript" (UI/screens/TranscriptViewer.tsx:697-700).
- **Transcript viewer.** Section heading "Transcribe again" (TranscriptViewer.tsx:959), a "Speech model" drop-down, and the one button **"Re-transcribe"** (TranscriptViewer.tsx:981). It has this label even for the very first transcription. It is drawn only if the source still has a playable recording (see Q4). It is off while a job is queued or running, and while the chosen model is known not to be installed (TranscriptViewer.tsx:978).
- **Library screen, above the sources list:** button **"Transcribe everything without a transcript"** (SH/api/background.ts:524; component UI/components/TranscribeAll.tsx, mounted at UI/screens/Library.tsx:1287). It asks first; then "Transcribe them" and "Cancel" (background.ts:537-538); then the status "1 source was put on the transcription list." / "N sources were put on the transcription list." (background.ts:535). This is the LIST (Q6).
- **Import, step "After import":** tick box "Transcribe audio and video" (UI/screens/import/StepOptions.tsx:95). Off by default (`transcribe: false`, StepOptions.tsx:18).
- **Capture screen:** radio "Transcribe" (UI/screens/Capture.tsx:1215).
- **Governance screen, "Automatic transcription":** switch "Transcribe captured audio and video automatically" (SH/api/background.ts:548).

Where a RUNNING single transcription can be seen:

1. **Transcript viewer, section "Transcribe again".** While the job is queued or running it shows, in a status area (TranscriptViewer.tsx:986-1000):
   - "Transcribing with the {model} model. This can take several minutes. You can leave this screen: the transcription goes on, and the new version will appear under Version. Re-transcribe is off for this source until it finishes."
   - A progress bar (aria-label "Transcription in progress"; filling once a progress figure is known, otherwise indeterminate).
   - A button "Stop transcribing" (TranscriptViewer.tsx:1004).
   - After Stop is pressed: "Stopping the transcription… The media helper is asked to stop; nothing of this run is saved."
2. **Library screen header, the "Background jobs" status area** (UI/components/JobsIndicator.tsx; mounted UI/screens/Library.tsx:872). A running transcription is a line "Transcribing recordings {done}/{total}" with a progress bar, e.g. "Transcribing recordings 37/100". The label is at Library.tsx:134. The service sends `done` as a whole percent and `total: 100` (SVC/transcriptions.ts:499-501). The line goes away at the `finished` event (Library.tsx:462-463). It shows only while the Library screen is open: JobsIndicator is mounted only at Library.tsx:872, so the Governance screen has no such area.
3. **Work lines (UI/components/WorkLines.tsx; on the Library screen at Library.tsx:1223 and on the Capture screen at Capture.tsx:1396).** They show only downloads and the transcription LIST, not a single transcription started by hand.
4. I searched all UI .tsx files for "Transcrib"; a single transcription started by hand has no other place where it is shown.

---

## 2. Setting the date, then pressing "Destroy raw data"

- **The date field is in the card "Retention and destruction"** (GovernanceSettings.tsx:460), labelled "Destroy raw data after" (GovernanceSettings.tsx:462), a date input. Changing it only edits the form text. It is **not saved** until the button **"Save changes"** at the bottom of the screen is pressed (GovernanceSettings.tsx:542-544). That button is off until the text differs from what is saved, or while the screen is read-only. After saving, "Saved." appears beside it (GovernanceSettings.tsx:548).
- **If the new date is later than a date already saved** (looser), a dialog "Record a reason" first asks for a "Reason" and "Approved by", with buttons "Record reason" and "Cancel" (GovernanceSettings.tsx:263-277 via `isLooser`; UI/screens/governanceModel.ts:199-202; dialog UI/components/ReasonDialog.tsx:102-114). An earlier date than the saved one, or a first date where none was saved, is not looser, so no reason is asked. A compliance profile that requires the date might also ask for a reason (`belowProfile`); I did not trace the profiles' values.
- **The "Due for destruction" list does NOT refresh when "Save changes" is pressed.** The list (component `Retention`, GovernanceSettings.tsx:1276) reads `GET …/retention` in only three places: when the screen opens (`useEffect(load, [load])`, line 1343), after "Save time zone" (line 1333), and after a destruction (line 1352). Saving the rules (`save`, lines 289-313) does not touch it, and the `Retention` card receives nothing tied to the save. So right after saving a past date the screen still says "Nothing is due for destruction." (line 1411) until the person leaves and reopens the Governance screen (it is a route, UI/routes/governance.tsx:36) or presses "Save time zone". Whether some parent re-renders the card with a new `api` object, which would also trigger a read, is NOT DETERMINED; nothing in this card's code does so.
- After the screen is reopened, a recording whose date has passed appears under the heading **"Due for destruction"** (GovernanceSettings.tsx:1407) as one line per source: `{title} (1 file)` or `({n} files)` (line 1415). While reading it says "Checking…" (line 1409). Which files count as due is the service's rule (SVC/routes/governance.ts:224, `retentionDue`); I did not trace the day rule (whether "yesterday" is due).
- **What else is needed before the button works:** the button **"Destroy raw data"** (line 1422) is off when nothing is due (`!assetIds.length`) or when the screen is read-only (`whyId`; the screen's own warning says why). Nothing else: no role, no profile rule, no second tick. The only confirmation is the dialog. The service requires a writable library and that every sent file is due (SVC/routes/governance.ts:246-259; refusal "Only raw originals that are due for destruction can be destroyed.").
- **Which files:** all of them. The press sends every due file of the project: `assetIds = due.flatMap(d => d.assetIds)` (GovernanceSettings.tsx:1342, 1349). There is no tick box or selection. Request: `POST /projects/{id}/retention/destroy` with `{ assetIds, confirm: true }` (UI/api/governance.ts:293).
- **The dialog:** title "Destroy raw data"; text "{1 raw original | N raw originals} will be overwritten and deleted, with the copies in this app's backups. This cannot be undone. Transcripts and other text made from them are kept." (GovernanceSettings.tsx:1430-1433); a field labelled "Type destroy to confirm"; buttons "Destroy permanently" and "Cancel" (UI/components/ReasonDialog.tsx:155-166). The typed word is matched ignoring letter case and spaces around it (ReasonDialog.tsx:143). "Destroy permanently" stays off until the word is typed.

---

## 3. Right after the destruction

- **Busy state:** from the press until the service answers, `busy` is true and the dialog stays open (GovernanceSettings.tsx:1345, 1430). During it the typing field is off, "Destroy permanently" is off, "Cancel" is off, and Escape does not close it (ReasonDialog.tsx:156-162, 28; `aria-busy` on the dialog, line 69). There is **no spinner and no changed wording**: "Destroy permanently" keeps its label, no "Destroying…". The client sets **no time limit** on this request (UI/api/client.ts:320-343, `send` has no timeout). So the dialog sits unchanged for as long as the service takes (the engine's wait of about 6 seconds, given in the brief, plus the overwriting; not traced here).
- **On success** the dialog closes (line 1353), the "Due for destruction" list is read again (line 1354) and says **"Nothing is due for destruction."** if nothing else is due. No "destroyed" sentence is shown outside the certificate list.
- **The certificate list** (component `Certificates`, GovernanceSettings.tsx:1471; shown under the due list unless the project is locked, line 1436). The new certificate is shown at once from the answer, newest first, and its heading takes the focus (lines 1511-1512, 1546-1548):
  - Section heading **"Destruction certificates"** (SH/api/destruction.ts:150).
  - A certificate heading **"Destruction certificate {file name}"** (destruction.ts:152; GovernanceSettings.tsx:1567-1569).
  - A sentence **"{n} file(s) destroyed on {time} by {researcher}."**, e.g. "1 file destroyed on 2026-12-04T10:15:00.000Z by Name." (destruction.ts:174-178; GovernanceSettings.tsx:1570-1575). `n` is the number of files in the certificate.
  - A numbered list of lines on the backups (GovernanceSettings.tsx:1578-1597).
  - A status line: first "Checking…" while the list is re-read, then "This certificate matches the project's audit log." or "This certificate is not confirmed by the project's audit log. It may come from an older version of the app, or the file may have been put in the folder by hand." (destruction.ts:161-164), or a service problem sentence.
  - A hint paragraph with the certificate's own notice: "Each file was overwritten with zeros and then deleted. This is a best effort: …" (LIB/retention.ts:175-176).
  - "Saved as `{library-relative file}`" (destruction.ts:155) and a button **"Copy the reading"** (destruction.ts:156), then "The reading was copied."
  - With no certificate: "No destruction certificate has been written for this project." (destruction.ts:153).
- **If the destruction fails** the dialog closes and a red message with the service's sentence (or "The raw data could not be destroyed.") appears under the button (GovernanceSettings.tsx:1355-1357, 1424-1428).
- Nothing on this screen mentions that a transcription was stopped. I found no such sentence in GovernanceSettings.tsx or in the certificate texts.

---

## 4. The stopped transcription afterwards, in the transcript viewer

**What the job carries.** A transcription ended by a destruction has status "cancelled" and the error `{ code: "CANCELLED", message: "The transcription was stopped before it finished. Nothing was saved." }` (SVC/transcriptions.ts:45, set at 427-430). The same error is built again from the journal record if the job is read back later (transcriptions.ts:88). That error has **no `reason` field**.

**How the viewer turns it into words.** `jobFailure` (TranscriptViewer.tsx:686) is set when the newest job is "failed" or "cancelled", has an error, AND (this screen saw it queued or running, OR the job's `updatedAt` is later than the newest transcript version, or there is no version at all: `laterThan` is true when the version time is undefined, line 150). Then `transcribeError(jobError(job))` (lines 146-148, 687) builds the sentence. Because the error has no `reason`, the switch on `err.reason` does not match; the code falls to `errorText(err, …)` (line 132), which for code "CANCELLED" has no lead sentence (UI/api/library.ts:481-492) and so shows the message alone: **"The transcription was stopped before it finished. Nothing was saved."** (The same words also exist as the `CANCELLED` case of `transcribeError`, TranscriptViewer.tsx:121-122, but a job's error does not take that path.)

**The decisive condition: that sentence is drawn only inside the branch where the source still has a recording.** The failure paragraph `{failureText && !busy && <p role="alert" className="ao-error">…}` (TranscriptViewer.tsx:1008-1012) sits inside the `media ? (…) : (…)` of the "Transcribe again" section (`media ?` at line 960; the other branch at line 1014-1015). `media` is the first original audio or video asset that is not destroyed (`isPlayableRecording`, UI/components/TranscriptLink.tsx:19-26; `media = source?.assets.find(isPlayableRecording)`, TranscriptViewer.tsx:689).

So, by case:

- **The person went to Governance, destroyed, and now opens the source again (the scenario).** The viewer mounts afresh and reads the source, whose recording now has status "destroyed" (the destruction sets it, LIB/repo/destroy.ts:180). `media` is undefined, so:
  - The Recording section says **"This source has no recording to play. Its transcript is shown below."** (UI/components/MediaTicketPlayer.tsx:108, used at TranscriptViewer.tsx:772).
  - The "Transcribe again" section keeps its heading "Transcribe again", and its body is only **"This source has no recording to transcribe."** (TranscriptViewer.tsx:1015). No speech-model drop-down, **no "Re-transcribe" or "Transcribe" button**, no progress, and **the stopped-transcription sentence is NOT shown** (it is in the other branch).
  - "Version" shows "No transcript yet" if nothing was saved (line 781), because a stopped job saves nothing. If the source had an earlier transcript, the Version drop-down lists it and its segments are shown (the dialog says transcripts are kept).
- **The viewer was left open on the source while the destruction ran** (not the scenario, but possible). The viewer reads the source only once on opening (the effect keyed on `key`, `attempt`, `tries.source`), so its `media` stays defined. When the job's "cancelled" event arrives it shows in red **"The transcription was stopped before it finished. Nothing was saved."** (this screen saw the job pending, so the first condition holds) and "Re-transcribe" becomes active again. No sentence says the recording is gone until the source is read again. If the recording was playing, its player ends with "This source has no recording to play. Its transcript is shown below." and no "Try again" (MediaTicketPlayer.tsx:386-388, answer `FILE_DESTROYED`).
- **Pressing "Re-transcribe" on that stale screen:** `POST …/sources/{id}/transcribe` (UI/api/transcripts.ts:57). The service (SVC/routes/transcription.ts:62-86) calls `transcriptionJob` (LIB/transcription-jobs.ts:50-59). `recordingOf` ignores destroyed originals (transcription-jobs.ts:31-33), so for a destroyed recording it throws `NoMediaError`, answered as 400 VALIDATION with the message **"This source has no video or audio file to transcribe."** (LIB/capture/link-capture.ts:167; SVC/errors.ts:217). The viewer shows it in the red failure paragraph (no lead for VALIDATION). While a destruction is still running on the file, the answer is 409 CONFLICT "The file this would be made from is no longer there." (SVC/errors.ts:231), shown as "Something changed in the meantime. The file this would be made from is no longer there." (lead: UI/api/library.ts:490). Both appear only where the failure paragraph is drawn, that is only on the stale screen where `media` is still defined.
- A job cancelled for a locked project (code PROJECT_LOCKED) is a different, "waiting" case (TranscriptViewer.tsx:139); not relevant here.
- **How long the sentence stays (where it is drawn):** while that job is the newest job and no newer transcript version hides it (the `laterThan` test, line 686). A newer job replaces it; it is not drawn while `busy` (a start is under way).

---

## 5. Does the screen update by itself?

Yes for the viewer and the work lines, by events, not polling.

- **Transcript viewer:** reads the job when it opens, then listens to the service's event stream; each `job.progress` event of kind "transcription" for this source replaces the job at once (TranscriptViewer.tsx:560-590). Each (re)connection of the stream reads the job again (line 571 `onOpen`). A dropped stream is tried again after 2000 ms (line 586). The service publishes an event when the job ends, including one ended by a destruction (SVC/transcriptions.ts:427-430, then `end`, publish at 455-463). So in the stale-screen case the red sentence appears by itself. What does NOT update by itself is the source record (the recording's "destroyed" state): it is read once, and again only when the person opens the source again (or presses "Try again" after a no-answer sentence).
- **Library header "Background jobs":** event-driven too (Library.tsx:449-465); the "Transcribing recordings" line goes away at the `finished` event.
- **Work lines (transcription list):** read at mount and at every opening of the stream, and kept current by `background.progress` events (UI/components/WorkLines.tsx header comment, lines 7-10).
- **Source details panel ("Viewing copies and text recognition"):** reads the source record when it opens or when the Library's `refreshKey` changes (SourceDetail.tsx:300-301); after "Try again" it re-reads every 2000 ms up to 60 times (SourceDetail.tsx:207-209, `retryPollMs = 2000`). Whether a destruction changes that key is NOT DETERMINED (I did not trace what raises `badgesVersion`).
- **Governance screen:** nothing by itself; the due list changes only as in Q2 and Q3.

---

## 6. The list of transcriptions

- **Where:** the section headed "Downloads and transcriptions" (SH/api/background.ts:562) on the Library screen and the Capture screen (WorkLines.tsx; Library.tsx:1223, Capture.tsx:1396). It shows ONE line for the whole list, not one row per recording.
- **What the line says (SH/api/background.ts:495-512):**
  - Running: `Transcribing: {done} of {total} — "{title of the recording being transcribed}"`, and a second line with the time left or "measuring…". Buttons "Pause" and "Stop" (background.ts:514; WorkLines.tsx:722-736).
  - Paused: "Transcriptions paused: {done} of {total} done." plus a reason; buttons "Continue" and "Stop".
  - Finished: "Transcriptions finished: all {total} done." or "Transcriptions finished: {done} of {total} done; {failed} could not be made." Button "Remove from this list".
- **The recording destroyed while it ran:** its job ends as "cancelled" (SVC/transcriptions.ts:427-430). The list marks the entry "cancelled", error CANCELLED (SVC/transcription-list.ts:304), and goes on to the next entry (the function returns `!l.cut.signal.aborted`, line 315; the module header says it "ends as cancelled and the list goes on", transcription-list.ts:10). A cancelled entry counts as neither done nor failed: it takes one off `total` (LIB/lists/transcription-list.ts:185; comment at 8-10). So the screen does NOT show "could not be made" for it. Example with two recordings, the first destroyed while running: the line shows `Transcribing: 0 of 1 — "{title of the second}"` and later "Transcriptions finished: all 1 done." If the destroyed one was the only entry, the total falls to 0, and an idle list with total 0 shows no title at all (SH/api/background.ts:503; the section is hidden when empty, WorkLines.tsx:492-493).
- **An entry still waiting when its recording is destroyed** is ended the same way before it starts ("Gone before its turn, or its recording destroyed … it ends as cancelled; the list goes on", SVC/transcription-list.ts:345-349, error `NO_MEDIA`); it also leaves the total.
- No per-item row, and no stopped-transcription sentence, appears anywhere in the list. NOT DETERMINED: how soon the line changes after the destruction (I read that the service publishes the list after each marking, transcription-list.ts:352, but did not trace the event delivery to the screen further).

---

## 7. A scan reading (OCR) instead

- **Seeing that a PDF is being read:**
  - The Library header "Background jobs" area has a label "Recognising text" (Library.tsx:134), but it draws a line only for events that carry numbers `done` and `total` (Library.tsx:451: `if (typeof d.done !== "number" || typeof d.total !== "number") continue;`). The service's OCR event is `{ kind: "ocr", projectId, sourceId, jobId, ok, code?, assetId? }` (SVC/state.ts:1363; LIB/import/ocr.ts:25-32), with no `done` or `total`. So **that label is never drawn for OCR**; I found no running-OCR indicator there.
  - The source's details panel (Library, open the source) has a section titled **"Viewing copies and text recognition"** (SourceDetail.tsx:696-698) listing the source's recorded OCR entries. Waiting: **"Text recognition of {file name} has not run yet. It runs in the background; if the media helper is not running, it waits until it is running."** (SourceDetail.tsx:753). Failed: **"Text recognition of {file name} did not finish: {reason} ({n} attempt(s))."** (SourceDetail.tsx:749). The reason comes from the list at SourceDetail.tsx:187-203 (for example "it was cancelled" for CANCELLED, "the original file is no longer there" for ORIGINAL_GONE, "the file has no text that could be recognised" for NO_TEXT; any other code: "the media helper could not finish it"). A "Try again" button is added when anything failed (SourceDetail.tsx:704-707).
  - A source whose OCR waits for a missing tool shows "This source's scanned pages have not been read: text recognition (OCR) is not installed on this computer." with a link (UI/components/MissingToolNotice.tsx:131-133).
- **Where a failed reading is shown:** only in that per-source section. There is **no project-wide list of OCR failures** on any screen I found (searched `packages/ui/src` for "text recognition", "Recognis", "ocr").
- **After the PDF's original is destroyed while being read:** the destruction removes the waiting OCR entries of the destroyed files from the source's record, failed or not (LIB/repo/destroy.ts:188-193, comment "FR-832 … go too"), and a reading cut by it is left "pending", not recorded as failed (LIB/import/ocr.ts:287). So once the source is opened again (read afresh) the section "Viewing copies and text recognition" shows nothing for that file (the section is hidden when its list is empty, SourceDetail.tsx:696). Nothing about it appears in any failure list. If the panel was open and had read the source before the destruction, it keeps the old line "Text recognition of … has not run yet…" until it re-reads (see Q5).

---

## 8. A viewing copy instead

- **Sign that a copy is being made:** only in the same per-source section: **"The viewing copy of {file name} has not been made yet. It is made in the background; if the media helper is not running, it waits until it is running."** (SourceDetail.tsx:767). That is the line for a recorded waiting entry (`pendingProxies`); there is no live "being made now" sentence. The Library header's label "Making viewing copies" (Library.tsx:134) is never drawn: proxy events are `{ kind: "proxy", projectId, sourceId, jobId, ok, code?, assetId? }` with no `done` or `total` (SVC/state.ts:1362; LIB/import/proxies.ts:95-104), so the numeric test at Library.tsx:451 skips them.
- **Sign afterwards that it was cut:** the destruction removes the pending viewing-copy entries of the destroyed originals from the record (LIB/repo/destroy.ts:181-186), and a copy cut by it stays "pending" and is dropped (LIB/import/proxies.ts:382-383). So after the source is read afresh there is **no sentence at all** about it: the section is absent if nothing else is pending. The failure sentence "The viewing copy of {file name} could not be made: {reason} ({n} attempt(s))." (SourceDetail.tsx:763) appears only for a copy recorded as failed for another reason; I found no path where a destruction produces it. A viewing copy that already exists is shown under "Pictures" with the caption "Viewing copy: {name}" (SourceDetail.tsx:171); destroyed files are left out of the pictures (SourceDetail.tsx:180).

---

## 9. The temporary folder (engine code, quoted because the person looks in Finder)

- **Work folder of a transcription job:** `<library>/.tmp/worker-<jobId>`, where `<jobId>` is the job's UUID (LIB/worker-client.ts:682, `join(root, ".tmp", \`worker-${id}\`)`). The job's output goes inside it (`worker-<id>/transcript`, LIB/transcription-jobs.ts:41); inside it the client makes `out` and, for an encrypted input only, `in` (worker-client.ts:711-724). It is made fresh at the start of every job, in a plain project too.
- **After a destruction has cut the job** (`setAsideAndHold`, LIB/destroy-jobs.ts:265-281): the folder is renamed at once to **`worker-<jobId>-<another random UUID>`** (line 267, `${path}-${randomUUID()}`), and in its original place **an empty file with the original name `worker-<jobId>`** (0 bytes, mode 600; `placeHolder`, destroy-jobs.ts:283-289) is written. The renamed folder is then overwritten and removed by the destruction (`destroyAside`, destroy-jobs.ts:163-181). If it could not be renamed (any error other than "not found"), the folder is overwritten where it stands and the empty file is put there afterwards (destroy-jobs.ts:172-178). If there was no folder at all, only the empty file is written (lines 272-275).
- **When the empty file `worker-<jobId>` is removed:** at the end of `destroyAside`, once what was set aside has been overwritten and removed AND the job has really finished (`void j.done.then(free)`, destroy-jobs.ts:190-192), or at once if the job had already left (`if (j.left) free()`). `free` removes the file and frees the name (`rmSync(folder, { force: true })`, `heldTemp.delete`, destroy-jobs.ts:183-189). If it cannot be removed it is left for a sweep: `worker-*` names that are not in use or held are removed as leftovers (`isStaleWorkDir`, LIB/tmp-registry.ts:21-26; `removeStaleTemp`, worker-client.ts:1212-1224), and the header comment of tmp-registry.ts says the next start's sweep removes a leftover empty file. In Finder a person can therefore see, for a short time, both the folder `worker-<id>-<uuid>` and the empty file `worker-<id>`, then neither.
- NOT DETERMINED: how long the empty file stays in practice; it depends on when the media helper reports the job stopped (the brief says a destruction waits at most about 6 seconds).

---

## What a person can and cannot see by hand

- Can see: the date, "Save changes" and "Saved."; after reopening Governance, the "Due for destruction" line; the dialog and its words; the certificate under "Destruction certificates"; "Nothing is due for destruction." afterwards.
- Can see on the source afterwards: "This source has no recording to play. Its transcript is shown below." and "This source has no recording to transcribe.", with no "Re-transcribe" button.
- Cannot see in that case: the sentence "The transcription was stopped before it finished. Nothing was saved." It is drawn only where the screen's copy of the source still has the recording, such as a viewer left open during the destruction.
- Cannot see: any Governance message about a stopped transcription, any spinner in the dialog, any running indicator for OCR or viewing copies, any project-wide list of OCR failures, any per-recording row in the transcription list (one counted line only; a cancelled recording just leaves the total).
- Can check in Finder: `<library>/.tmp/` for `worker-<id>` (an empty file after the destruction) and, briefly, `worker-<id>-<uuid>`.

---

## 10. Editing a kept transcript after its recording is destroyed

**Answer in one line: the viewer still OFFERS editing, but every save is refused by the engine. A kept transcript cannot be edited into a new version once its recording is destroyed.**

**1. Is editing offered?** Yes. None of the editing controls is inside the `media ?` branch or gated on the recording:
- Timed transcript: each segment has a button `Edit` (aria-label "Edit segment at {time}"), drawn for every segment, off only while a save runs (TranscriptViewer.tsx:929-930). The list is drawn on `!locked && transcript?.timed` (line 869). Only the "Follow playback" box (line 856, `&& media`) and the clickable segment time (a plain, non-button time without media) depend on the recording.
- Untimed transcript: button "Edit text" (line 844), then a "Text of this version" box.
- Once something is changed: buttons "Save edits as a new version" and "Discard edits", and the words "Edits not saved yet." (lines 790-799). "Save edits as a new version" is off only while saving.
- I found no speaker-name or mark controls in the viewer (searched for "speaker"); the only editing is segment text or whole text.
- While viewing a version, the unchanged segments keep their machine flags ("Flagged for review: …") as before.

**2. What a save sends and what happens.**
- Client: `api.save` = `POST /projects/{id}/sources/{sid}/transcripts` with `{ format: "vtt"|"txt", text, basedOn }` (UI/api/transcripts.ts:55; TranscriptViewer.tsx:503-507). Service route: SVC/routes/sources.ts:518-532, which calls `addTranscriptVersion`.
- Engine (LIB/transcript-segments.ts:376-456): with `basedOn`, the new version's `derivation.parents` are copied from the edited version's own parents (line 390). A machine transcript's parents are `[media.id]`, the recording (LIB/transcript-store.ts:53). A human edit inherits the same list. So the parent is the destroyed recording.
- `repo.addDerivedAsset` (LIB/repo/assets.ts:100-108) checks every parent: if it is missing or has status "destroyed" it throws, with the comment "Nothing may be derived again from destroyed raw data (R92 I4)": `DestroyedParentError` for a destroyed one (LIB/repo/errors.ts:198-202), `MissingParentError` for a gone one. Nothing is written.
- The service maps both to 409 CONFLICT "The file this would be made from is no longer there." (SVC/errors.ts:186).
- Exception, not the normal case: a transcript version whose `parents` list is empty would use itself as parent (transcript-segments.ts:390) and not be refused. Machine transcripts always carry the recording, so I did not find that case in normal use.
- **On screen after pressing save:** a red alert `Your edits were not saved and are still here. Something changed in the meantime. The file this would be made from is no longer there.` (TranscriptViewer.tsx:522; the lead "Something changed in the meantime." comes from UI/api/library.ts:490, CONFLICT, then the service message). The edits stay in the boxes; "Save edits as a new version" can be pressed again with the same result. No notice "Saved as a new version" appears.

**3. Other actions on a kept transcript that write something (one line each).**
- Export of the transcript: NOT DETERMINED. The viewer has no export button (searched "export" in TranscriptViewer.tsx: only the module's own exports). I did not trace the project export screens.
- Quoting or annotating a passage: not offered in the viewer (no quote, note or code control found there). NOT DETERMINED for other screens; I found no screen in `packages/ui/src/screens` named for quotes, notes or coding.
- Translation: no translation screen or button exists in `packages/ui/src` (only a governance processing line, governanceModel.ts:28); not offered.
- "Re-transcribe": not drawn without the recording (Section 4); on a stale screen it is refused 400 "This source has no video or audio file to transcribe."

Not traced: that `basedOn` always names a version with the recording as parent for every kind of transcript in older libraries (NOT DETERMINED for transcripts made by older versions of the app).
