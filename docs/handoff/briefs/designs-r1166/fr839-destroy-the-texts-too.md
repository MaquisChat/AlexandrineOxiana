# A tick box that also destroys the texts (FR-839, decision 39 a)

Design paper, 25 December 2026 (UTC). Nothing is built. It replaces the paper of 16 December that was lost (`docs/handoff/LEDGER.md:6273`).

I read the code at af85a1f8 and compared it with the next line, `wip/r1165-line` at 7a5e16ac. The newest join, `wip/r1166-join` at bf87010e, holds that line and changes no file that the tasks touch. Line numbers are those of af85a1f8 unless I say otherwise. I ran nothing: no test, no build, no browser.

How sure each statement is: **[R]** I read it in the code. **[T]** An existing test covers it (I did not run it). **[I]** My own conclusion.

## 1. In short

1. The "Destroy raw data" window gets one tick box, off at every opening: also destroy the texts made from these files.
2. Ticked, these go together with the files they were made from: transcripts (corrected ones too), subtitles, and the text of scanned pages and saved web pages. They leave the search and the app's backups as well.
3. Not ticked, everything happens as today.
4. Either way, each source's details, highlights and notes are kept, and so is the text of a post. But once a source has no PDF left, no screen can show or delete its highlights and notes. That is so today too.
5. The tick box covers everything on the list "Due for destruction", not one source. It cannot reach a transcript whose recording was destroyed earlier.
6. The engine and the service can already do this. The change is small, but it destroys work for good, so it takes the full process.
7. One new sentence is needed, and two more are offered. One question of 8 December is still open; the tick box does not wait for it.
8. **Found on the way:** signed consent forms count as raw data. In a project that holds identifiable information, so do articles, books and transcripts added as Word or PDF files. All of them are destroyed today, ticked or not (section 8).

## 2. What the owner has already decided

- **Decision 39, checks page, 8 December 2026** (`docs/review/owner-answers-2026-12-08.md:55`): "(a) Add a tick box to the “Destroy raw data” dialog, off by default: also destroy the texts made from these files. One new sentence, for you to read first. A small change."
- **The same question in the chat that day** (`:24`): "the tick box, plus (on the later list) destroying ONE source with its texts." The record adds: "The tick box is decided; the list entry waits for the owner's word." Section 6 asks for that word.
- **Decision 40 (a)** (`:56`): a kept transcript can still be corrected after its recording was destroyed. Built on the next line (FR-842).

So these are not asked again: whether there is a tick box, which window it is in, and that it is off by default. The question as it was put is in `docs/review/final-review-for-the-owner.md:2124`, the entry in `docs/review/final-review/final-review-list.md:951`.

## 3. What happens today

**Who meets it.** A person whose project has a date under "Destroy raw data after" that has passed, with stored raw files in sources marked as identifiable. On the Governance page they see the list "Due for destruction", press "Destroy raw data", type "destroy" and press "Destroy permanently".

**What they cannot do [R].** The window says the texts are kept, and the app offers no way to destroy them with a certificate. No screen and no command sends the option for it; only tests do. Four buttons delete whole sources: "Undo import", and, while a source waits in the import's review queue, "Skip", "Merge" and "Merge into the likely duplicate" (`import/bulk/review.ts:193-210`, `ReviewQueue.tsx:2428`, `:2474-2479`). They only delete: nothing is overwritten, and there is no certificate.

| Part | Place |
|---|---|
| The card: list, button, press, window | `packages/ui/src/screens/GovernanceSettings.tsx:1663`, `:1677`, `:1600-1616`, `:1686-1690` |
| The request (no option for texts) | `packages/ui/src/api/governance.ts:361` |
| The service takes the option; without it, "no" | `apps/library-service/src/routes/governance.ts:299-332` (`:305`, `:318`) |
| The one rule of what goes along | `packages/library/src/repo/destroy.ts:69-85` |
| Plan, backups, certificate | `packages/library/src/retention.ts:403-554` |
| The window's shared component | `packages/ui/src/components/ReasonDialog.tsx:19-52`, `:136-182` |
| The certificate's words on the screen | `packages/shared/src/api/destruction.ts:149-232` |

**The next line** has the same engine, window component and certificate words. The card has the same text with other line numbers (`GovernanceSettings.tsx:1718`, `:1804`, `api/governance.ts:393`, the service's `governance.ts:321`). Build there: it also holds FR-842 and the library check of R1088.

## 4. The design

### 4.1 The tick box

- It stands between the explanation and the field "Type destroy to confirm".
- It is off at every opening. "Cancel", Escape, an error and a finished destruction all reset it. It cannot be changed while the destruction runs.
- The window starts on its heading, as the app's yes/no windows do (`ReasonDialog.tsx:185-206`), and no longer in the typed field. With the keyboard or a screen reader, a person then meets everything in order: explanation, tick box, field, buttons. A second press of Space or Enter after opening ticks nothing. The price is two more Tabs. A screen reader also reads the explanation at opening; today it does not (`:158`).
- Ticked, the request says `includeDerived: true`. Not ticked, it leaves the option out, as today.
- The last sentence of the explanation changes with the tick box, because "Transcripts and other text made from them are kept." is untrue once it is ticked. A screen reader reads out the sentence that takes its place.

**Before and after.** The list "Due for destruction" stays as it is: each source's title and its number of raw files, without counting texts. The certificate counts every file, texts included, and can say in one line that texts were among them (N3 in section 5).

### 4.2 What is destroyed and what is not

| Thing | Off (as today) | On | Place |
|---|---|---|---|
| Every stored raw file that is due: recordings, scans, saved pages, photos, the platform's data file and comments | destroyed | destroyed | `retention.ts:185-200` |
| Signed consent forms | **destroyed**: they count as raw data | destroyed | `consent-docs.ts:157-165` |
| In a project that holds identifiable information, every added or found file: an article, a book, a transcript as Word or PDF (.vtt, .srt and .txt cannot be added) | **destroyed**: they count as raw data | destroyed, with the text read from them | `import/common.ts:93`, `import/attach.ts:156`, `:384-388`, `import/bulk/run.ts:2090-2096`, `find/runner.ts:1577-1586` |
| Viewing copies of videos and photos | destroyed | destroyed | `repo/destroy.ts:77`, `import/proxies.ts:41-46` |
| Transcript made by the app (two files) | kept | **destroyed** | `transcript-store.ts:41-65` |
| Corrected transcript (every saved version is a file) | kept | **destroyed** | `transcript-segments.ts:438-461` |
| Subtitles saved with a video | kept | **destroyed**, unless only the platform's data file was saved with them | `capture/link-capture.ts:666-688` |
| Text read from a scanned PDF | kept | **destroyed** | `import/ocr.ts:265-286` |
| Text of a saved page | kept | **destroyed** | `capture/browser-capture.ts:449-457` |
| The words of these texts in the search (subtitles are not searchable today) | found | **gone** | `repo/destroy.ts:205-211`, `index/load.ts:83` |
| The app's backups that hold any of these files | removed; a fresh one, with the texts, is tried first | removed; a fresh one, without them, is tried first | `retention.ts:454`, `:547`, `:909-915` |
| The source's details, with the text of a post; citations are made from them | kept | kept | `capture/link-capture.ts:628`, `capture/browser-capture.ts:141` |
| Highlights and notes with the passages they quote, also those from Zotero and in e-books | kept | kept, but see the first note | `repo/annotations.ts:163-164`, `import/zotero-local.ts:549-558`, `import/zotero-common.ts:121-123` |
| The dated copies of a captured profile (name, description, links, number of followers), one from each check, each also in the profile's folder | kept | **kept: never reached** | `capture/profile-capture.ts:722`, `:1094`, `:1109-1117` |
| Text whose recording was destroyed EARLIER, and later corrections of it | kept | **kept: out of reach** | `retention.ts:185`, `:432-434`, `repo/destroy.ts:75` |
| Texts of linked files, of sources not marked as identifiable, of files not yet due | kept | kept | `retention.ts:185`, `:195` |
| Copies in other projects; exports; what a cloud service or a backup program keeps | not touched | not touched | `retention.ts:426-428`; the certificate says it in general words, `:177-178` |
| Old copies of the library left by a move | named on the certificate if they hold any of the files | the same, now looking for the texts too | `retention.ts:460` |

Notes, all **[R]**:

- **Highlights and notes.** Only the reader lists them, and it opens only a stored PDF (`ReaderLink.tsx:13-28`, `Reader.tsx:1008`). Once a source has no PDF left, its highlights and notes are still in the library and still found by the search, but no screen can show or delete them, and no export carries them (`export/refman-export.ts:35`, FR-841). If another PDF is left, the reader still lists those on the destroyed one, but cannot delete them (`AnnotationList.tsx:436`).
- **Translations.** The app makes none. A later one goes by the same rule if it names the transcript it came from.
- **Highlights and citations that point into a destroyed text.** There are none: nothing in the app can mark a place in a transcript or in a page's text yet. The data model has room for it (`core/src/model/anchor.ts:12-49`), so whoever builds that must decide this then.
- **A text cannot come back by itself.** The app refuses to make anything new from a destroyed file (`repo/assets.ts:187-196`).
- **Texts that name no origin are never reached,** because the rule follows the file that a text says it was made from. These are the dated copies of a profile, and subtitles saved when only the platform's data file came along (`link-capture.ts:667`, `:680`). Task 4 mends the second for new captures.

### 4.3 Every state that matters

| State | What happens | How I know |
|---|---|---|
| No texts were made, or the project is older than this change | The tick box is there and off. Without texts it does nothing more, and the certificate gets no extra line. Nothing is converted. | [R], [I] |
| Texts kept from an earlier destruction | Not touched and not mentioned. | [T] next line, `fr842-edit-after-destroy.test.ts:294` |
| Encrypted project, unlocked | As in a plain project. The sealed files are overwritten, the certificate is sealed, and the words leave the memory. | [T] `retention-plan-stale.test.ts:145`, `index/destroyed-text.test.ts:327` |
| Nothing is due; the project is locked; the library is read-only, also because another computer or a second copy of the app has it open | The button is off, with today's reason, so the tick box cannot be reached. If the project is locked while the window is open, the press does nothing, and the engine refuses as well. | [T] `GovernanceSettings.test.tsx:881-926`, `retention-plan-review.test.ts:220`, `:235`; [R] `GovernanceSettings.tsx:1601`, `library.ts:366-394` |
| Another library was opened in another window | If it holds a copy of the project, today's request would destroy the files there. Task 1 makes the service refuse it. | [R]; for the rules a run showed the same gap (R1088) |
| A file is not on the disk at that moment: moved by hand, or not yet brought by a synced folder | It is marked as destroyed and stands on the certificate, though nothing was overwritten. If it arrives later, it lies in the folder **[I]**. The same for raw files and texts, ticked or not. A disk that answers with an error stops the destruction instead. | [R] `repo/destroy.ts:180-181`, `repo/io.ts:60-68` |
| The file with a source's highlights is not there or cannot be read | Any edit of the source makes its record forget the highlights, and the next edit deletes their file. A destruction is such an edit. So it is today; a repair is planned (`wip/fr1005-kept-highlights`). | [R] `repo/sources.ts:286-299`, `:370-392`, `repo/destroy.ts:197` |
| A transcription or a scan reading is running on one of the files | It is ended and saves nothing, ticked or not, as today. | [T] `fr834-service-destroy.test.ts:179`, `fr834-destroy-ends-jobs.test.ts:368`, `:489` |
| A text is saved while the destruction is being prepared | The plan is made again, up to three more times, so the new text goes too. After that comes today's general error, and nothing is destroyed. | [T] `retention-plan-stale.test.ts:111`, `:266` |
| A correction is open and unsaved in another window while its transcript is destroyed | It can no longer be saved. The screen keeps it and says "Your edits were not saved and are still here."; closing that window loses it. | [T] next line, `fr842-service-edit-after-destroy.test.ts:161`; [R] `TranscriptViewer.tsx:440-471`, `:575` |
| A crash half way | Before the change is committed, all of it is taken back. After that, the next opening finishes the overwriting. If the disk refuses, today's warning stays on the screen. A drive that goes away half way is not checked (task 8). | [T] `retention-plan-stale.test.ts:360`; [R] `repo/txn.ts:1051` |
| A stop | None once the press is made, as today: "Cancel" and Escape are off. If the app is closed before the change begins, nothing is destroyed. If it is closed during the change, the change is finished, and the backups are dealt with at the next opening. | [T] `close-during-attach.test.ts:499`, `:531` |
| An older version of the app opens the library | It meets nothing new. The engine has been able to write destroyed texts since 10 November (8f701759). | [R] |
| A backup is brought back into a library | No screen and no command does that yet; only tests do. The engine leaves the destroyed texts out, and also any other file with exactly the same content. | [R] `repo/restore.ts:622-692` (`:669`) |

### 4.4 What is recorded

Nothing new is stored, and no file format changes. **[R]**

- **The text's record** stays, as it does for a recording: path, checksum, "destroyed" and the date (`repo/destroy.ts:183`). It holds none of the words.
- **The certificate** already says whether texts were included, and lists each file with its kind, path and checksum (`retention.ts:484-494`). It is never rewritten.
- **The audit log** gets the same entries as today: `retention.destroy`, with the id of every destroyed file, texts included (`repo/destroy.ts:226-237`); a short report, `retention.destroyed` (`retention.ts:521`); and `retention.backups`, if backups held any of the files (`repo/destroy.ts:284`, `retention.ts:967`).

### 4.5 What guards the person

- The tick box is off at every opening, and nothing remembers it.
- Only files whose date has passed can go. This is checked for the list, again by the service, and again inside the change.
- The label names the corrected transcripts, because they can be days of work. The explanation says "This cannot be undone." and what stays.
- The word "destroy" must be typed. "Cancel" and Escape work until the press.
- The person's name and every file go on the certificate.

There is no undo, no waiting time, and no count of the texts beforehand.

### 4.6 What stays as it is

The engine, the project's rule, the list of what is due, the certificate file, the audit log, and a destruction without the tick. The "Delete old copy" window uses the same component and stays exactly as it is. The service changes in one point only: it refuses a request meant for another library (task 1).

### 4.7 Other ways, and why not

- **The tick box below the typed word.** People who type, press Tab and then Space would tick it by habit.
- **The cursor on the tick box at opening.** Pressing Space twice on the first button would tick it.
- **The cursor in the typed field, as today.** The tick box would lie above it, and a person using a screen reader could miss it.
- **Show it only when there are texts, or say how many.** The list of what is due knows only raw files, and a count needs more words. It can come with FR-869.
- **A project rule instead of a tick box.** This is not what was decided, and it would act unseen at the moment that counts.
- **A second typed word.** It is more work and not more care; the label does more.
- **Let it reach texts kept from earlier.** One tick for two new recordings could then destroy every transcript kept on purpose for years.
- **Say, when it is not ticked, that these texts cannot be destroyed later.** The answer in section 6 may change that.

## 5. Every word a person reads

New words are in italics.

**Not ticked**

> 2 raw originals will be overwritten and deleted, with the copies in this app's backups. This cannot be undone. Transcripts and other text made from them are kept.
>
> [ ] *Also destroy the texts made from these files: transcripts (corrected ones too), subtitles, and the text of scanned pages and saved web pages.*
>
> Type destroy to confirm [ ............ ]
>
> [Destroy permanently] [Cancel]

**Ticked:** the last sentence above the tick box gives way to this. Without N2 it simply disappears.

> *Each source's details, highlights and notes are kept, and so is the text of a post. Once a source has no PDF left, its highlights and notes can no longer be shown or deleted.*

**The one new sentence that is needed.** The owner was promised one, and the tick box can be built with it alone. The short form is almost what the owner chose on 8 December; the long form says what goes.

| No. | Place and moment | Text |
|---|---|---|
| **N1** | The tick box: its label, which is also its accessible name | **"Also destroy the texts made from these files: transcripts (corrected ones too), subtitles, and the text of scanned pages and saved web pages."** Other: "Also destroy the texts made from these files." |

**Two extras.** Each can be refused, and nothing else changes.

| No. | Place and moment | Text | Why |
|---|---|---|---|
| **N2** | Explanation, last sentence, when ticked | **"Each source's details, highlights and notes are kept, and so is the text of a post. Once a source has no PDF left, its highlights and notes can no longer be shown or deleted."** Other: "Each source's details, highlights and notes are kept." | Someone who must remove everything a participant said learns what stays, and what to delete before. |
| **N3** | Certificate on the screen, second line, and in "Copy the reading"; only when texts were among the files | **"Among these files are the texts made from the raw originals."** Other: "The texts made from these files were destroyed too." | One interview can give "3 files destroyed", because the app's transcript is two files. Nothing else says why the number is higher. |

What to know when reading them:

- **The second sentence of N2 is true today as well,** without the tick, and nothing says so. If a source's page lists its highlights one day, that sentence goes away.
- **The dated copies of a captured profile stay too,** and no sentence names them (section 8, entry 4).
- **"Subtitles".** The app has three words for these files: "subtitles" on the Optional tools screen (`ao_worker/toolpins.py:274`), "captions" after a capture (`link-capture.ts:695`) and "platform-captions" in a source's list of files. "Captions" also means the words under a post (`shared/src/api/scheduled-checks.ts:107`), so "subtitles" is the clearest.
- **The source's list of files** gets one line for each destroyed file. An interview with the app's transcript shows "transcript · destroyed on Dec 7, 2026" twice, and once more for each corrected version.

**Existing words, unchanged**

- The window: "Destroy raw data", "1 raw original" or "2 raw originals" with the rest of the explanation, "Type destroy to confirm", "Destroy permanently", "Cancel" (`GovernanceSettings.tsx:1686-1690`, `ReasonDialog.tsx:136-182`). A screen reader now reads the explanation at opening.
- The certificate's first line, which counts the texts too: "3 files destroyed on (time) by (name)." (`shared/src/api/destruction.ts:174-179`)
- A line in the source's list of files: "transcript · destroyed on Dec 7, 2026"; the same with "platform-captions", "ocr-text" or "page-text" (`SourceDetail.tsx:165-171`)
- A transcription that was ended: "The transcription was stopped before it finished. Nothing was saved." (`apps/library-service/src/transcriptions.ts:45`)
- Beside the button that is off: "This project is locked, so its rules cannot be changed until it is unlocked." and "This library is open read-only here, so its rules cannot be changed." (`packages/ui/src/routes/governance.tsx:249-251`)
- On the card after a failed try: "This project is locked. Its passphrase is needed.", "This library is open read-only, so nothing can be changed.", "The disk is full. Free some space and try again.", "Something went wrong. Nothing was changed by this request unless it says otherwise.", "That library has been closed, so nothing was changed." (`apps/library-service/src/errors.ts:144`, `:135`, `:245`, `:254`, `:139`), "The raw data could not be destroyed." (`GovernanceSettings.tsx:1611`), "Only raw originals that are due for destruction can be destroyed." (service `governance.ts:312`), "These files are not due for destruction under the project's retention rule now; nothing was destroyed" (`repo/destroy.ts:301`)
- After a crash, if the disk refuses: "A destruction of raw data in (project) did not finish: some files could not be overwritten yet. …" (`StatusBanner.tsx:169`)

## 6. The question for the owner

On 8 December you gave two answers. In the chat: the tick box, and on the list for later, destroying ONE source with its texts. On the checks page: the tick box only. So one point is open.

**Should destroying one source together with its texts go on the list for later?** It is meant for a participant who withdraws before the project's date has come. Today a withdrawal only puts that person's sources in the review queue, and nothing is deleted (`Fieldwork.tsx:742-744`).

- **(a) Yes, on the list for later (recommended).** It gets its own short paper, and you read its words first. It could also reach transcripts kept from an earlier destruction. The accepted design promises that everything about one person can be found, exported or erased, with a record (`docs/handoff/SPEC.md:495`).
- **(b) No, the tick box only.** That promise then stays open, and a withdrawal goes on as today.

The tick box is the same either way.

**A second question comes with entry 1 of section 8, not with the tick box:** may signed consent forms be destroyed with the raw data? (a) No, they stay off the list (recommended: keeping them can be changed later, destroying them cannot). (b) Yes, as today.

## 7. Tasks, in order

All on the next line. "Full process" means tests first and two independent reviews with planted faults.

### Can start now, each on its own small branch: no new word, no further answer

**Task 1. The request names its library.** Small, about 20 lines. Full process: the case is rare, but this press cannot be undone.
- Files: the service's `routes/governance.ts`, `packages/ui/src/api/governance.ts`, `GovernanceSettings.tsx`, and their tests.
- Fails today: the answer that lists what is due names its library, and the press sends that library's number back.
- Fails today: for another library the service refuses before it reads or writes anything, with "That library has been closed, so nothing was changed.", and the page reads the list again. The rules already have this check (next line, service `governance.ts:174-177`).
- Guard: a request that names no library is served as today, for older screens.
- Limit: two copies of a library that share one number cannot be told apart (R1088, point 3).

**Task 2. Proof that every kind of text goes.** Small to medium, tests only. Lighter process.
- File: a new test in `apps/library-service/src`, built like the next line's `fr842-service-edit-after-destroy.test.ts`. In an encrypted project, through the real route, with the option on.
- Destroyed: a transcript made by the app (both files), a corrected version, subtitles, the text of a scan, the text of a saved page. Each file is gone, marked, on the certificate, named in the audit log and not found by the search, and the old backups that held it are gone.
- Kept: a highlight with its quote, a note, another source's transcript, the corrected transcript of a recording destroyed earlier, and a dated copy of a profile.
- One text is missing on the disk: the destruction succeeds and marks it, as today.
- I expect these to pass today. They are proof before the option gets a door. If one fails, task 6 stops. Only two tests destroy a text through the route so far, both in a plain project: the text of a scan (`fieldwork-governance.test.ts:265`) and the app's transcript (next line, `fr842-service-edit-after-destroy.test.ts:161`).

**Task 3. An old error goes away** (FR-655, WB6 M3, second half). Small. Lighter process.
- Files: `GovernanceSettings.tsx`, `GovernanceSettings.test.tsx`.
- Fails today: the first try fails, the second works, and the error is no longer on the card.

**Task 4. Subtitles saved without a recording get an origin.** Small, one line and its test. Full process, because it decides what a destruction takes.
- Files: `capture/link-capture.ts:667`, `link-capture.test.ts`.
- Fails today: when only the platform's data file was saved, the subtitles name it as their origin, and a destruction with the option takes them along. Those saved before stay as they are.

### Can be written now, but joined only with the tick box

**Task 5. The window can start on its heading and tell its explanation.** Small, about 15 lines. Same branch as tasks 6 and 7.
- Files: `ReasonDialog.tsx` (two options of `ConfirmDialog`; `useTrap` stays as it is), `ReasonDialog.test.tsx`.
- Fails today: asked to, the window starts on its heading, and Tab goes to the tick box, the field and the buttons in that order.
- Fails today: asked to, the explanation is the window's description, without the tick box's label.
- Guard: not asked to, nothing changes. "Delete old copy" still starts in its typed field (`dialogs.r145.test.tsx:437`, `:814-835`).

### Waits for the owner: one branch, full process

**Task 6. The tick box.** Waits for N1, and for a yes or no to N2. Small, about 50 lines. After tasks 1, 2 and 5, and after `wip/fr1005-kept-highlights`, because the window says that highlights are kept.
- Files: `GovernanceSettings.tsx`, `packages/ui/src/api/governance.ts`, their tests, `dialogs.r145.test.tsx`.
- Fails today: the tick box is there, off, with N1 as its name, and the window starts on its heading. The row at `dialogs.r145.test.tsx:913` expects the typed field and changes with it.
- Fails today: ticked, the request holds the option, "… are kept." is gone, and N2 is shown in a status element.
- Fails today: ticked, then "Cancel", Escape or a failed request; opened again, it is off.
- Fails today: while the request runs, it cannot be changed.
- Guards: not ticked, the request leaves the option out and today's sentence stands; locked while the window is open, nothing is sent.

**Task 7. The certificate line.** Waits for N3. Small, about 10 lines.
- Files: `shared/src/api/destruction.ts`, `destruction.test.ts`, `GovernanceSettings.tsx`, `GovernanceSettings.certificates.test.tsx`.
- Fails today: when a listed file is derived and not a viewing copy, the line is the second one on the screen and in the copied reading.
- Guards: no line for raw files only, for a viewing copy only, or for a certificate that does not say what its files are.

**Task 8. Before it counts as done.** The two reviews; then a rehearsal in the running app with synthetic data, a screen reader, and a drive that goes away half way; then the check for the owner, written from what the screen shows (R889); then lines 80 to 82 of the feature guide.

The owner could read the words of FR-869 (name the viewing copies in this window) and FR-844 point 1 (a sign of work while it runs) at the same sitting. Both are about this window.

## 8. Risks, what must not break, what I could not find out

**For the list of faults, now.** All of these are so today, with or without the tick. Only entry 7 is partly mended here (task 1).

1. **Signed consent forms are destroyed with the raw data [R].** The app stores each one as a raw, identifiable file, and it stands on the list as "Consent form P-012" (`consent-docs.ts:141-168`). It is the proof that a person agreed, and ethics boards often want it kept longer than the recordings **[I]**. The question is in section 6.
2. **Nothing on the list can be left out, and the list does not say what a file is [R].** It shows a title and a number of files, and no screen can change what counts as raw for one source. Someone with a Word transcript or an article on it can easily misread "Transcripts and other text made from them are kept."
3. **Highlights and notes of a source that has no PDF left can be neither shown, deleted nor exported [R]** (first note in section 4.2). The source's page could list them.
4. **The dated copies of a captured profile are never reached [R]** (section 4.2). Whether the project's date should cover them is for the owner.
5. **The certificate says that each file was overwritten, also for a file that was not on the disk [R]** (`repo/destroy.ts:180-181`, `retention.ts:177-178`). It should say which files were not found. That needs words.
6. **A merge in the review queue drops texts [R].** It carries over only the raw files (`import/bulk/review.ts:193`). A transcript or a scan's text made while the source waited is deleted.
7. **The Governance page's requests name no library, except for the rules [R].** After task 1 these are left: the time zone, the protocol documents, "Back up now", the certificates. R1088, point 5, wanted them listed; I found no entry.
8. **For whoever builds the screen that brings a backup back [R]:** a file with the same content as a destroyed one is left out, whichever project it belongs to, and called "destroyed earlier under a retention rule" (`repo/restore.ts:669`, `:688`, R92). For texts that can be wrong: two recordings without speech have identical transcripts. Decide then whether only a text's own number should count.

**Risks**

- **Corrected transcripts go for good,** backups included. That is the purpose of the tick box, and the reason for the label and the full process.
- **On an SSD, overwriting is only a best effort,** for texts as for recordings. The certificate already says so.
- **Small words that show up more often:** "ocr-text · destroyed on …" on the source's list, as for live files; destroyed files without a mark in the review queue (FR-867); "Its transcript is shown below." when both are gone, reachable only by going back (`MediaTicketPlayer.tsx:108`).
- **FR-911:** a transcript saved without naming its version can get the wrong recording as its origin, and would then go with that one. The app's own screen always names it (`TranscriptViewer.tsx:555-557`).

**Must not break**

- A destruction without the tick, and the "Delete old copy" window.
- A kept transcript and its corrections stay when another recording is destroyed with its texts (FR-842).
- No destroyed word is left in the search or its files (FR-833). No job runs on, or saves, after a destruction (FR-834).
- Nothing of a locked project is shown, the new certificate line included.

**What I could not find out**

- What the four questions of the lost paper were. I found one that is still open.
- How the window looks and sounds, and how long a destruction with many texts takes. Nothing was run or measured.
- Whether the places on the next line still hold after its last merge is repaired. I read its committed state only.
