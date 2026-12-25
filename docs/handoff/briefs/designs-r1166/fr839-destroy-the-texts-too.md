# A tick box that also destroys the texts (FR-839, decision 39 a)

Design paper, 25 December 2026 (UTC). Nothing is built. It replaces the paper of 16 December that was lost (`docs/handoff/LEDGER.md:6273`).

I read the code at af85a1f8 and compared it with the next line, `wip/r1165-line` at 7a5e16ac. Line numbers are those of af85a1f8 unless I say otherwise. I ran nothing: no test, no build, no browser.

How sure each statement is: **[R]** I read it in the code. **[T]** An existing test covers it (I did not run it). **[I]** My own conclusion.

## 1. In short

1. The "Destroy raw data" window gets one tick box, off at every opening: also destroy the texts made from these files.
2. Ticked, the transcripts (corrected ones too), the subtitles and the text of scanned and saved pages are destroyed together with the files they were made from, and they leave the search and the app's backups as well.
3. Not ticked, everything happens as today.
4. Either way, each source's details, highlights and notes stay, with the passages they quote.
5. The tick box covers everything on the list "Due for destruction", not one source, and it cannot reach a transcript whose recording was destroyed earlier.
6. The engine and the service can already do this, so only the screen is missing; but it destroys work for good, so it takes the full process.
7. One new sentence is needed, three more are recommended, and the one question for the owner does not hold up the tick box.
8. **Found on the way:** a transcript that a person adds as a Word or PDF file counts as raw data, and is destroyed today, ticked or not, while the window says that transcripts "are kept" (section 8).

## 2. What the owner has already decided

- **Decision 39, checks page, 8 December 2026** (`docs/review/owner-answers-2026-12-08.md:55`): "(a) Add a tick box to the “Destroy raw data” dialog, off by default: also destroy the texts made from these files. One new sentence, for you to read first. A small change."
- **The same question, asked in the chat that day** (`:24`): "the tick box, plus (on the later list) destroying ONE source with its texts." The record adds: "The tick box is decided; the list entry waits for the owner's word."
- **Decision 40 (a)** (`:56`): a kept transcript can still be corrected after its recording was destroyed. Built on the next line (FR-842).

The question as it was put is in `docs/review/final-review-for-the-owner.md:2124`; the entry is `docs/review/final-review/final-review-list.md:951`.

So these are not asked again: whether there is a tick box, which window it is in, and that it is off by default.

## 3. What happens today

**Who meets it.** A person whose project has a date under "Destroy raw data after" that has passed, with stored raw files in sources marked as identifiable. On the Governance page they see the list "Due for destruction", press "Destroy raw data", type "destroy" and press "Destroy permanently".

**What they cannot do [R].** The window says the texts are kept, and the app offers no way to destroy them. No screen and no command sends the option for it; only tests do. No screen deletes a source. "Undo import" can remove a whole import, but it only deletes: nothing is overwritten, and there is no certificate.

| Part | Place |
|---|---|
| The card, the list, the button | `packages/ui/src/screens/GovernanceSettings.tsx:661`, `:1663`, `:1677` |
| The press, and the window | `GovernanceSettings.tsx:1600-1616`, `:1686-1690` |
| The request (no option for texts) | `packages/ui/src/api/governance.ts:361` |
| The service takes the option; without it, "no" | `apps/library-service/src/routes/governance.ts:299-332` (`:305`, `:318`) |
| The one rule of what goes along | `packages/library/src/repo/destroy.ts:69-85` |
| Plan, backups, certificate | `packages/library/src/retention.ts:403-554` |
| The window's shared component | `packages/ui/src/components/ReasonDialog.tsx:19-52`, `:136-182` |
| The certificate's words on the screen | `packages/shared/src/api/destruction.ts:149-232` |

**The next line.** The engine's destruction, the window component and the certificate's words are the same there. The destruction card has the same text with other line numbers (`GovernanceSettings.tsx:1718` and `:1804`, `api/governance.ts:393`, the service's `governance.ts:321`). Build on the next line, because it also holds FR-842.

## 4. The design

### 4.1 The tick box

- It stands between the explanation and the field "Type destroy to confirm".
- It is off at every opening. "Cancel", Escape, an error and a finished destruction all reset it. It cannot be changed while the destruction runs.
- Ticked, the request says `includeDerived: true`. Not ticked, the request is exactly today's (a test pins it, `GovernanceSettings.test.tsx:351`).
- The last sentence of the explanation changes with it, because "Transcripts and other text made from them are kept." is untrue once it is ticked. A screen reader is told of the change.
- The cursor still starts in the typed field, as today, and Shift+Tab leads back to the tick box. A screen reader reads the explanation at opening; today it does not (`ReasonDialog.tsx:158` ties no description to the window).

**Before and after.** The list "Due for destruction" stays as it is: each source's title and its number of raw files, without counting texts. The certificate counts every file, texts included, and gets one line when texts were among them (N3 in section 5).

### 4.2 What is destroyed and what is not

| Thing | Off (as today) | On | Place |
|---|---|---|---|
| Every stored raw file that is due: recordings, scans, saved pages, photos, platform data | destroyed | destroyed | `retention.ts:185-200` |
| Viewing copy of a video | destroyed | destroyed | `repo/destroy.ts:77` |
| Transcript made by the app (two files) | kept | **destroyed** | `transcript-store.ts:41-65` |
| Corrected transcript (every saved version is a file) | kept | **destroyed** | `transcript-segments.ts:438-461` |
| Subtitles saved with a video | kept | **destroyed** | `capture/link-capture.ts:666-690` |
| Text read from a scanned PDF | kept | **destroyed** | `import/ocr.ts:265-286` |
| Text of a saved page | kept | **destroyed** | `capture/browser-capture.ts:449-457` |
| The words of these texts in the search (subtitles are not searchable today) | found | **gone** | `repo/destroy.ts:205-211`, `index/load.ts:83` |
| The app's backups that hold any of these files | removed; a fresh one, with the texts, is tried first | removed; a fresh one, without them, is tried first | `retention.ts:454`, `:547`, `:909-915` |
| Transcript added as a Word or PDF file | **destroyed**: it counts as raw data | destroyed | `import/attach.ts:402`, `import/bulk/run.ts:1921` |
| Highlights and notes, with the passages they quote | kept | kept | they can stand only on a PDF: `repo/annotations.ts:163-164` |
| The source's details, a post's own words kept in them, and citations | kept | kept | citations are made from the details: `core/src/citation/csl-map.ts` |
| Text whose recording was destroyed EARLIER, and later corrections of it | kept | **kept: out of reach** | `retention.ts:185`, `:432-434`, `repo/destroy.ts:75` |
| Texts of linked files, of sources not marked as identifiable, of files not yet due | kept | kept | `retention.ts:185`, `:195` |
| Exports and other copies written out before | not touched | not touched | the app cannot reach them **[I]** |
| Old copies of the library left by a move | named on the certificate if they hold any of the files | the same, now looking for the texts too | `retention.ts:460` |

Notes, all **[R]**:

- **Imported transcripts.** Files of the kinds .vtt, .srt and .txt cannot be added to the app at all (`import/attach.ts:156`, `:173-178`). Word and PDF files can, as raw data (see the table).
- **Translations.** The app makes none; the word stands only in a comment (`retention.ts:203`). A later one goes by the same rule if it names the transcript it came from.
- **Highlights and citations that point into a destroyed text.** There are none. Nothing in the app can mark a place in a transcript or in a page's text yet, although the data model has room for it (`core/src/model/anchor.ts:12-49`). Whoever builds that must decide this then.
- **A text cannot come back by itself.** The app refuses to make anything new from a destroyed file (`repo/assets.ts:187-196`).
- **A text stored without the name of its file is never reached.** From the app's own screens that happens only to subtitles saved without any recording or picture (`link-capture.ts:667`, `:680`).

### 4.3 Every state that matters

| State | What happens | How I know |
|---|---|---|
| First use, or no texts were made | The tick box is there and off. Ticked, it does nothing more, and the certificate gets no extra line. | [I] |
| A project from before this change | It works at once. Nothing is converted. | [R] |
| Texts kept from an earlier destruction | Not touched and not mentioned. | [T] next line, `fr842-edit-after-destroy.test.ts:294` |
| Encrypted project, unlocked | As in a plain project. The sealed files are overwritten, the certificate is sealed, and the words leave the memory. | [T] `retention-plan-stale.test.ts:145`, `index/destroyed-text.test.ts:327` |
| Locked project | The button is off with today's reason, and no certificate is shown. If it is locked while the window is open, the press does nothing, and the engine refuses as well. | [R] `GovernanceSettings.tsx:1601`; [T] `retention-plan-review.test.ts:220`, `:235` |
| Read-only library | The button is off with today's reason. | [T] `GovernanceSettings.test.tsx:881-926` |
| Nothing is due | The button is off, so the tick box cannot be reached. | [R] `:1677` |
| A transcription or a scan reading is running on one of the files | It is ended and saves nothing, ticked or not, as today. | [T] `fr834-service-destroy.test.ts:179`, `fr834-destroy-ends-jobs.test.ts:368`, `:489` |
| A text is saved while the destruction is being prepared | The plan is made again, up to three more times, so the new text goes too. After that comes today's general error, and nothing is destroyed. | [T] `retention-plan-stale.test.ts:111`, `:266` |
| A crash half way | Before the change is committed, all of it is taken back. After that, the next opening finishes the overwriting. If the disk refuses, today's warning stays on the screen. | [T] `retention-plan-stale.test.ts:360`; [R] `repo/txn.ts:1051` |
| A stop | None once the press is made, as today: "Cancel" and Escape are off. If the app is closed before the change begins, nothing is destroyed. If it is closed during the change, the change is finished, and the backups are dealt with at the next opening. | [T] `close-during-attach.test.ts:499`, `:531` |
| An older version of the app opens the library | It meets nothing new. The engine has been able to write destroyed texts since 10 November (8f701759). | [R] |
| A backup kept elsewhere is restored into this library | The destroyed texts are left out, like the recordings. | [R] `repo/restore.ts:622-692` |

### 4.4 What is recorded

Nothing new is stored, and no file format changes. **[R]**

- **The text's record** stays, as it does for a recording: path, checksum, "destroyed" and the date (`repo/destroy.ts:183`). It holds none of the words.
- **The certificate** already says whether texts were included, and lists each file with its kind, path and checksum (`retention.ts:484-494`). It is never rewritten.
- **The audit log** gets one entry, `retention.destroy`: the certificate's name and checksum, the backups to remove, and the id of every destroyed file, texts included (`repo/destroy.ts:226-237`). The Audit log page shows it as today.

### 4.5 What guards the person

- The tick box is off at every opening, and nothing remembers it.
- Only files whose date has passed can go. This is checked for the list, again by the service, and again inside the change.
- The label names the corrected transcripts, because they can be days of work.
- The explanation says "This cannot be undone." and what stays.
- The word "destroy" must be typed. "Cancel" and Escape work until the press.
- The tick box is not between the typed word and the button, so nobody ticks it by habit on the way.
- The person's name and every file go on the certificate.

There is no undo, no waiting time, and no count of the texts beforehand.

### 4.6 What stays as it is

The engine, the service, the project's rule, the list of what is due, the certificate file, the audit log, and a destruction without the tick. The "Delete old copy" window uses the same component. It looks and works the same; a screen reader now reads its explanation at opening too.

### 4.7 Other ways, and why not

- **The tick box below the typed word.** People who type, press Tab and then Space would tick it by habit.
- **The cursor on the tick box at opening.** Pressing Space twice on the first button would tick it.
- **Show it only when there are texts, or say how many.** The list of what is due knows only raw files, and a count needs more words. It can come with FR-869.
- **A project rule instead of a tick box.** This is not what was decided, and it would act unseen at the moment that counts.
- **A second typed word.** It is more work and not more care; the label does more.
- **Let it reach texts kept from earlier.** One tick for two new recordings could then destroy every transcript kept on purpose for years.

## 5. Every word a person reads

New words are in italics.

**Not ticked**

> 2 raw originals will be overwritten and deleted, with the copies in this app's backups. This cannot be undone. Transcripts and other text made from them are kept. *The app cannot destroy these texts later.*
>
> [ ] *Also destroy the texts made from these files: transcripts (corrected ones too), subtitles, and the text of scanned and saved pages.*
>
> Type destroy to confirm [ ............ ]
>
> [Destroy permanently] [Cancel]

**Ticked:** the last two sentences above the tick box give way to this one.

> *Each source's details, highlights and notes stay in the library, with the passages they quote.*

| No. | Place and moment | Text | Status |
|---|---|---|---|
| **N1** | The tick box: its label, which is also its accessible name | **"Also destroy the texts made from these files: transcripts (corrected ones too), subtitles, and the text of scanned and saved pages."** Other: "Also destroy the texts made from these files." | NEW, needed |
| **N2** | Explanation, last sentence, when ticked | **"Each source's details, highlights and notes stay in the library, with the passages they quote."** Other: "Each source's details, highlights and notes are kept." | NEW, recommended |
| **N3** | Certificate on the screen, second line, and in "Copy the reading"; only when texts were among the files | **"Among these files are the texts made from the raw originals."** Other: "The texts made from these files were destroyed too." | NEW, recommended |
| **N4** | Explanation, last sentence, when not ticked | **"The app cannot destroy these texts later."** Other: leave it out. | NEW, recommended until there is a later way (section 6) |
| | The window's title | "Destroy raw data" | EXISTING `GovernanceSettings.tsx:1686` |
| | Explanation, always | "1 raw original" or "2 raw originals", then " will be overwritten and deleted, with the copies in this app's backups. This cannot be undone." | EXISTING `:1688` |
| | Explanation, only when not ticked | "Transcripts and other text made from them are kept." | EXISTING `:1688` |
| | What a screen reader reads when the window opens | the explanation, as it stands above | EXISTING words, now read out |
| | The field and the two buttons | "Type destroy to confirm", "Destroy permanently", "Cancel" | EXISTING `ReasonDialog.tsx:136-182`, `GovernanceSettings.tsx:1686` |
| | Certificate, first line; it counts the texts too | "3 files destroyed on (time) by (name)." | EXISTING `shared/src/api/destruction.ts:174-179` |
| | The source's list of files, one line for each destroyed text | "transcript · destroyed on Dec 7, 2026"; the same with "platform-captions", "ocr-text" or "page-text" | EXISTING pattern `SourceDetail.tsx:165-171` |
| | A transcription that was ended | "The transcription was stopped before it finished. Nothing was saved." | EXISTING `apps/library-service/src/transcriptions.ts:45` |

**Refusals and errors** are all EXISTING and unchanged:

- Beside the button that is off: "This project is locked, so its rules cannot be changed until it is unlocked." and "This library is open read-only here, so its rules cannot be changed." (`packages/ui/src/routes/governance.tsx:249-251`)
- On the card after a failed try: "This project is locked. Its passphrase is needed.", "This library is open read-only, so nothing can be changed.", "The disk is full. Free some space and try again.", "Something went wrong. Nothing was changed by this request unless it says otherwise.", "That library has been closed, so nothing was changed." (`apps/library-service/src/errors.ts:144`, `:135`, `:245`, `:254`, `:139`), "The raw data could not be destroyed." (`GovernanceSettings.tsx:1611`), "Only raw originals that are due for destruction can be destroyed." (service `governance.ts:312`), "These files are not due for destruction under the project's retention rule now; nothing was destroyed" (`repo/destroy.ts:301`)
- After a crash, if the disk refuses: "A destruction of raw data in (project) did not finish: some files could not be overwritten yet. …" (`StatusBanner.tsx:169`)

**Which new ones are needed.** The owner was promised one sentence. That is N1, and the tick box can be built with N1 alone. The other three each prevent a misunderstanding:

- **Without N2,** the last sentence simply disappears when the box is ticked. Someone who wants to remove everything a participant said would not learn that quoted passages stay in highlights and notes.
- **Without N3,** the number on the certificate goes up and nothing says why. One interview with a transcript made by the app gives "3 files destroyed", because that transcript is two files.
- **Without N4,** nobody is told that leaving the box empty is final too.

"Subtitles" is chosen because the app also says "captions" for the words under a post (`shared/src/api/scheduled-checks.ts:107`).

## 6. The question for the owner

**If you destroy the recordings and keep the transcripts, should the app be able to destroy those transcripts later?**

Today it cannot: once a recording is gone, the app has no way left to destroy the transcript made from it. The tick box does not change that, because it works only at the moment the recording goes.

- **(a) Yes, one source at a time (recommended).** You open a source and destroy what is left of it, with a certificate. This also helps when one participant withdraws. It goes on the list for later, with its own short paper and its own words for you to read.
- **(b) Yes, and also all kept texts of a project together,** for example ten years after the recordings. This is (a) plus a second date in the project's rules: a larger piece, also for later.
- **(c) No.** The tick box is the only moment. Transcripts you keep then stay, and the window goes on saying so.

What the answer changes: with (a) or (b), N4 goes away once the later piece is there; with (c), it stays for good. It also settles the entry left open on 8 December (section 2). The tick box itself is the same in all three cases.

## 7. Tasks, in order

Tasks 1, 2, 3, 5 and 6 are one branch on the next line, with the **full process**: tests first, two independent reviews with planted faults.

### Can start now: no new word, no further answer

**Task 1. The window can hold a tick box.** Small, about 15 lines.
- Files: `ReasonDialog.tsx` (a place between the explanation and the field), `ReasonDialog.test.tsx`.
- Fails today: with a tick box there, the cursor starts in the typed field. Today's rule takes the first control (`:23`).
- Fails today: the explanation, without the tick box's label, is the window's description.
- Guard: Shift+Tab from the typed field goes to the tick box. It turns red if the builder only sets the starting place, because `:40-42` then jumps to "Cancel". That jump must hold only for an element that is not itself a stop, such as a heading.
- Must stay green: `dialogs.r145.test.tsx` (`:437`, `:886-924`) and the tests of the "Delete old copy" window.

**Task 2. The request can carry the choice.** Small, a few lines.
- Files: `packages/ui/src/api/governance.ts`, `governance.test.ts`.
- Fails today: when asked for, the request holds `includeDerived: true`.
- Guard: when not asked for, it is exactly today's request.

**Task 3. Proof that every kind of text goes.** Small to medium, tests only.
- File: a new test in `apps/library-service/src`. In an encrypted project, through the real route, with the option on.
- Destroyed: a transcript made by the app, a corrected version, subtitles, the text of a scan, the text of a saved page. Each file is gone, marked, on the certificate and not found by the search, and the old backups that held it are gone.
- Kept: a highlight with its quote, a note, another source's transcript, and the corrected transcript of a recording destroyed earlier.
- I expect these to pass today. They are proof before the option gets a door, not red tests. If one fails, task 5 stops. The only test today that destroys a text through the route covers one kind, in a plain project (`fieldwork-governance.test.ts:265`).

**Task 4. An old error goes away** (FR-655, WB6 M3, second half; same function). Small. Lighter process.
- Files: `GovernanceSettings.tsx`, `GovernanceSettings.test.tsx`.
- Fails today: the first try fails, the second works, and the error is no longer on the card.

**For the records, at once:** the two entries proposed in section 8.

### Waits for the owner

**Task 5. The tick box.** Waits for N1, and for a yes or no to N2 and N4. Small, about 40 lines. It needs tasks 1 and 2.
- Files: `GovernanceSettings.tsx`, `GovernanceSettings.test.tsx`.
- Fails today: the tick box is there, off, with N1 as its name, and the cursor is in the typed field.
- Fails today: ticked, the request holds the option, "… are kept." is gone, and N2 is shown in a status element.
- Fails today: ticked, then "Cancel", Escape or a failed request; opened again, it is off.
- Fails today: while the request runs, it cannot be changed.
- Guards: not ticked, today's request and today's sentence; locked while the window is open, nothing is sent.

**Task 6. The certificate line.** Waits for N3. Small, about 10 lines.
- Files: `shared/src/api/destruction.ts`, `destruction.test.ts`, `GovernanceSettings.tsx`, `GovernanceSettings.certificates.test.tsx`.
- Fails today: when a listed file is derived and not a viewing copy, the line is the second one on the screen and in the copied reading.
- Guards: no line for raw files only, for a viewing copy only, or for a certificate that does not say what its files are.

**Task 7. Before it counts as done.** The two reviews; then a rehearsal in the running app with synthetic data and a screen reader; then the check for the owner, written from what the screen shows (the rule of R889); then lines 80 to 82 of the feature guide.

**Task 8. The later way.** Waits for the question in section 6. Its own paper.

The owner could read the words of FR-869 (name the viewing copies in this window) and FR-844 point 1 (a sign of work while it runs) at the same sitting. Both are about this window.

## 8. Risks, what must not break, what I could not find out

**Risks**

- **Corrected transcripts go for good,** backups included. That is the purpose of the tick box, and the reason for the label and the full process.
- **A transcript added as a Word or PDF file is destroyed today,** ticked or not **[R]**. In a project whose rules say it holds identifiable information, every added file is marked as identifiable by itself (`import/common.ts:93`), and the list shows only a title and a number of files. The window's sentence speaks of texts "made from them", which is true, but easy to misread. **I propose an entry on the list of faults now:** the list or the window should name such files, with words for the owner. This paper does not solve it.
- **Highlights of a destroyed PDF are kept and still found by the search, but no screen shows them any more [R].** They are drawn only in the reader, which opens only a stored PDF (`ReaderLink.tsx:14-21`, `index/db.ts:731`). This is so today, and it is why N2 says "stay in the library". **I propose an entry for this too.**
- **On an SSD, overwriting is only a best effort,** for texts as for recordings. The certificate already says so (`retention.ts:177-178`).
- **Small words that show up more often:** "ocr-text · destroyed on …" on the source's list, as for live files; destroyed files without a mark in the review queue (FR-867); "Its transcript is shown below." when both are gone, reachable only by going back (`MediaTicketPlayer.tsx:108`).
- **FR-911:** a transcript saved without naming its version can get the wrong recording as its origin, and would then go with that one. The app's own screen always names it (`TranscriptViewer.tsx:555-557`).
- **The request does not name the library,** as today. The next line's new check covers only the rules.

**Must not break**

- A destruction without the tick, down to the request.
- A kept transcript and its corrections stay when another recording is destroyed with its texts (FR-842).
- No destroyed word is left in the search or its files (FR-833). No job runs on, or saves, after a destruction (FR-834).
- Nothing of a locked project is shown, the new certificate line included.

**What I could not find out**

- What the four questions of the lost paper were. I found one that changes what is built.
- How the window looks and sounds. A person using a screen reader starts in the typed field, below the tick box, and could miss it. If the rehearsal shows that, the window can start on its heading, as other windows do; the price is one more key press for everyone.
- How long a destruction with many texts takes. Nothing was measured.
- Whether the places on the next line still hold after its last merge is repaired. I read its committed state only.
