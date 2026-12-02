# R22 task U report: "a library folder that is gone", the screens (FR-795, R796 rulings 19, 20 I1, 21)

Worktree `.claude/worktrees/kg-2`, branch `r22-u-gone-screens`, base a9ebdbf, head **eb87c3f**. Three commits, one per built point. Not pushed. Only `packages/ui/` changed. No CSS was touched. `git status --short` is empty.

## 1. S3 becomes S3a and S3b (0551aa0)

**Code**
- `components/SourceWaitNotice.tsx:85-95`:
  - `s3aText(minutes)` and `s3bText(minutes)` build the sentences.
  - `S3A_TEXT` and `S3B_TEXT` are those with `GONE_KEYS_KEPT_MINUTES`. The number is never typed into the sentence.
  - `S3_TEXT` is removed; nothing else imported it.
- Rendering (`:322-328`): one span where S3 was, holding S3b when `projectsLocked`, else S3a when `projectsKept`.
  - Never both. A frame carrying both says S3b, the later state.
  - The order S1, S2, S3a/S3b, S4, S5 is unchanged. The live region (`role="status"`) is T7's, unchanged.
- `api/sourceWait.ts:47`: `libraryFolderOf` keeps `projectsKept` when it is exactly `true`, as for the other keys.

**Tests** (`SourceWaitNotice.test.tsx`). All failed first: 10 failures, because the constants did not exist and `projectsKept` was dropped.
- "the sentences, word for word": S3a and S3b are pinned word for word. A second check shows the number comes from the constant: `s3aText(25)` differs only by "25 minutes".
- The `it.each` "projectsKept or projectsLocked / downloadsStopped / otherLibrary add S3a or S3b / S4 / S5, in that order". It has 9 cases, including both keys together, which gives S3b only.
- "only an exact true counts": two new rows, `projectsKept: "yes"` and `gone: "yes"` with `projectsKept`.
- New: "projectsKept then projectsLocked: S3a becomes S3b in place, one change in the same live region". It asserts:
  - the region is the same element and is still `role="status"`;
  - the children are S1, S2, S3b, S4;
  - the history is exactly one change;
  - repeated identical frames add nothing;
  - focus is not moved.

**T7's tests changed (named)**
- "the sentences, word for word (R759 ruling 6)": the S3 pin is replaced by the S3a and S3b pins.
- "projectsLocked / downloadsStopped / otherLibrary add S3 / S4 / S5, in that order": renamed, and `S3_TEXT` is replaced by `S3B_TEXT`. The `projectsKept` rows were added.
- "S over L1; L2 over S; …": `S3_TEXT` is replaced by `S3B_TEXT` in 3 places. Its frame says `projectsLocked`.
- "a key that is not exactly true adds nothing": `projectsKept: 1` added to its frame.

## 2. A failed reopen shows "Library not found" on the Library screen (ea9a0ba)

**Code:** `routes/library.tsx:145-155`. `onClosed` is now `closed()`:
- it clears the project from the address, as `chooser()` did;
- it sets `loading`;
- it bumps `looks`, so the route's own first look (`GET /libraries`, with its time limit) runs once more.

`viewOf` then gives "not-found" for `notFound`, and the chooser after a deliberate close. "Switch library" still goes straight to the chooser.

**Tests** (`routes/library.test.tsx`). Both failed first: the first timed out on the chooser; the second got 2 requests where 3 were expected.
- "a failed automatic reopen … shows “Library not found” with “Wait for the drive”, not the chooser; the look is made once". `GET /libraries` is asked exactly twice.
- "a deliberate close (nothing not found) gives the chooser; the look is made once, with no loop". The test waits until the chooser's own list is drawn, then expects exactly 3 requests: the first look, the one look, and the chooser's read.

**Existing test changed (named):** "when the service reports the library closed, goes back to the chooser". Its `GET /libraries` answered `current` for ever, which the service does not do after a close. It now answers `current` once, then the list without `current`. With the old mock and the new code, each look would find the library open again.

## 3. The Reader keeps the document and the note while the folder is gone (eb87c3f)

### What happens today, path by path (found by reading, then by the failing tests)

- **A later range** (`Reader.tsx` `open`, then the transport, then `openPdf`'s `onRangeFailure`):
  - A 503 fails the transport for ever ("nothing more is fetched, ever").
  - The handle dies, and `handle.failed` calls `fail(stateOf(…))`. The failure view, "PDF not shown" / "This PDF could not be opened.", replaces everything.
  - The canvases are cleared, and `AnnotationList` with its `NoteEditor` is unmounted, so the note's text is lost. This happens for a plain project too.
  - Seen in the first run of the new tests: the state view's `h2` was there, and no page box was left.
- **A page render:** it has no request of its own. It waits on pdf.js, which waits on the range, so it fails by the path above.
- **The document's load** (first range and opening): the failure view, "PDF not shown". Nothing has been drawn and no note is open yet. **Left as it was** (see NEEDS A RULING 2).
- **The annotations' own requests:**
  - The list (once a document is open): a 503 shows `loadError` with "Try again"; nothing unmounts.
  - Note save, recolour and delete while read-only: `AnnotationList` returns doing nothing (`AnnotationList.tsx:959`). The editor stays open with its text.
  - Nothing changed here.
- **A9's question** (`routes/reader.tsx` `ask`): `GET /projects` answered 503 counts as a failed question and is asked again every 2 s. It never ends the reader. Nothing changed.
  - At the adoption, an encrypted project found `unlocked: false` ends the reader as "locked". See NEEDS A RULING 1.

### What was built (about 70 product lines)

**`routes/reader.tsx`**
- New state `folderGone` (`:146-151`).
- It is set from `library.state`'s `libraryFolder` (true only while open and gone) and from `source.wait` frames that carry `libraryFolder` (`:322-330`).
- It is kept through a lost stream, and passed to the screen as `folderGone` (`:463`).

**`screens/Reader.tsx`**
- New prop `folderGone` (`:198-203`), with a header note (`:22-24`).
- `goneRef`, and a set of parts waiting for the folder, released when `folderGone` turns false (`:289-317`).
- `askOpen` (`:396-409`): once the document is open, a range refused `LIBRARY_OFFLINE` while `folderGone` waits until the folder is back, then is asked for again.
  - If the document ends meanwhile, the wait is dropped (AbortError, which the transport treats as not a failure).
  - Any other error, or `LIBRARY_OFFLINE` with the folder not said gone, throws as before.

**Results**
- pdf.js simply waits; the handle stays alive.
- Pages already drawn stay drawn.
- `AnnotationList` and the `NoteEditor` stay mounted, keeping their text and focus.
- A page that needs the missing part stays the existing empty page box (a `group` "Page N of M" with no canvas). **No new sentence**: the existing placeholder is used.
- When the library is open again (same id, read-write, no `libraryFolder`), the waiting ranges are asked for again. The pages are drawn at the page the person was on, and the note can be saved.

**Tests** (`screens/Reader.test.tsx`, new describe "ReaderRoute: the library's folder gone while reading"). The real transport is used, with a stand-in handle whose pages 6 and later need the later part of the file.
1. "a range refused LIBRARY_OFFLINE while the folder is said gone keeps the reader and the note being typed, with its focus; once the library is open again the range is read and the note can be saved". **Failed first:** the state view replaced the reader. It asserts:
   - page 1 is still drawn;
   - `destroy` is not called;
   - the textarea keeps its value and `document.activeElement`;
   - typing goes on;
   - after the adoption, the range is asked again and handed to pdf.js;
   - `Save note` sends a PATCH with the whole text.
2. "a page that cannot be drawn while the folder is gone stays an empty page box, with nothing new said; once the library is open again it is drawn, at the page where the person was". **Failed first:** no page box was left. Here the folder is said gone by a `source.wait` frame. Removing that branch in the route makes this test fail (mutation, restored).
3. "LIBRARY_OFFLINE while the folder is NOT said gone ends the document as before": "PDF not shown" / "This PDF could not be opened.", and `destroy` is called. It passed before and after, as it should.
4. "any other failure while the folder is said gone ends the document as before": a network error gives "Library service not reachable". It passed before and after.

## 4. Report only: the Lock control while gone with `projectsKept`

- **Shown and enabled.** "Lock project" is rendered when `project?.encrypted && !locked` (`screens/Library.tsx:857-870`).
  - Its only `disabled` is `!project`. It does not read `readOnly` (`:298`), unlike "New recovery code…" next to it (`:871-874`).
  - `locked` (`:300`) comes from the project list. While gone, `GET /projects` is refused S6, so the list keeps its last answer, `unlocked: true`. The control therefore stays shown and enabled in the read-only, offline library.
- **What a press does:** `edit("Locking the project", …)` (`:736-741`) sends `POST /projects/:id/lock`.
  - If accepted (task G), `markLocked` updates the list, and `refresh` reads the lists again. Those reads are refused S6 while gone, so a sentence in S6's words may then be shown.
  - If refused, "Locking the project could not be done." or S6 in the service's words.
- **One more thing:** after the time runs out (`projectsLocked`), the screen's list still says unlocked. "Lock project" stays offered for a project already locked, until the list is read again after the reopen.

## Sentences new or changed (word for word)
- S3a: "The projects you had unlocked stay unlocked for 10 minutes. If the folder is not back by then, they are locked, and you will need their passphrases again. To lock them sooner, quit the app."
- S3b: "The projects you had unlocked were locked, because the folder was gone for more than 10 minutes; you will need their passphrases again. If you were typing in one of them, copy your text somewhere else now: it cannot be saved here."
- No longer said: S3, "The projects you had unlocked were locked when the folder went; you will need their passphrases again."
- The Reader: **no new sentence.** The empty page box is the existing placeholder, so "This page cannot be shown until the library's folder is back." is NOT built.

## NEEDS A RULING
1. **An encrypted project's note at the reopen depends on the service's order (task G).**
   - At the adoption's `library.state`, the Reader asks `GET /projects`. If the carried keys have not yet unlocked the project, the answer is `unlocked: false`, and the Reader ends "locked", which unmounts the note.
   - **Recommendation:** task G publishes the adoption state only after the carried keys are handed over, or its test asserts that `GET /projects` says unlocked when that state is heard. The UI cannot tell "not yet" from "locked".
2. **"The document is read again" is built as "the ranges that waited are asked for again".**
   - The document is not reopened: reopening would unmount `AnnotationList` (its `handle` clean-up empties the annotations), which loses the note.
   - Each range asked again is still checked against the file's length (`FileChangedError`).
   - A document that failed while *opening* during the gone time keeps today's failure view and "Open again". It is not opened again by itself.
   - **Recommendation:** accept this. If an automatic reopen of a failed opening is wanted, it is a small change in the screen.
3. **The 5 to 10 s before "gone" is said.**
   - A range refused before the route has heard the gone state ends the document as today.
   - Also, a 503 that overtakes the `library.state` frame on its way: the service publishes before it answers, so this is unlikely.
   - It is the same class as ruling 6's accepted window. **Recommendation:** list it under FR-795.
4. **The annotation list refused S6 while gone** keeps "Try again", which does not ask again by itself after the reopen. **Recommendation:** leave it, or make the reopen ask again (a few lines).

## Not as the brief expected
- With `GONE_KEYS_KEPT_MINUTES` set to 1 the sentences would say "1 minutes", and with `Infinity`, "Infinity minutes". Under (a) or (c) of decision 35 the sentence needs another look, not just the constant.
- Today, the Library route's `onClosed` path (`library.tsx`) never read `notFound`. That was I1 as found.

## Files run (each alone, `nice -n 10`)
- `SourceWaitNotice.test.tsx`: 78 passed.
- `App.test.tsx`: 19 (run twice).
- `routes/library.test.tsx`: 17.
- `screens/Reader.test.tsx`: 63.
- `Reader.firstReads`: 4.
- `Reader.find`: 25.
- `Reader.highlights`: 31.
- `ReaderHandover`: 3.
- `Reader.keyboard`: 43.
- `routes/reader.firstReads`: 7.
- `routes/reader.find`: 22.
- `routes/reader.test`: 13.
- `Library.reader`: 9.
- `import/ReviewQueue`: 130.
- `@ao/ui` typecheck: clean.
- `lint:css` / `lint:colours`: not run (no CSS touched).
- The scratch copy `u-reader-route.orig.tsx` in my own scratchpad was removed by exact name.

## Fix round

A fresh implementer, on the coordinator's eight rulings on the review. Branch `r22-u-gone-screens`, from eb87c3f to head **6b7b782**: eight commits, one per point. Not pushed. Only `packages/ui/` changed. No CSS was touched. `git status --short` is empty. Every new test was seen failing first unless it says otherwise.

### 1. The waits are released only by the adoption's `library.state` (310d993)
- `routes/reader.tsx:152-157, 338, 471`: a new counter, `openAgain`. It moves on with each `library.state` that says this library open with no `libraryFolder`. The `source.wait` frames still set the displayed `folderGone` (`:330-334`).
- `screens/Reader.tsx:203-211` (the prop), `:300-325`: the waiting parts are released only when `openAgain` moves on. They are no longer released when `folderGone` turns false. `folderBack` (`:326-342`) no longer resolves at once.
- A `library.state` with `open: false` ends the reader as "closed" (the route unmounts the screen). The waits end with an AbortError and nothing is asked.
- **Tests** (`screens/Reader.test.tsx`, in the describe "the library's folder gone while reading"):
  - "the folder's null frame alone asks for nothing; the adoption's library.state asks for the waiting part once". It failed first: `[2048, 2048]`, length 2, where 1 was expected.
  - "a library.state that says the library closed drops the waiting parts without asking for them, and no failure view comes first". A MutationObserver records every h2: only "Library closed" is seen. It failed first the same way.

### 2. A part refused again waits again (e96ea33)
- `screens/Reader.tsx:437-452`, `askOpen`:
  - a part that has waited once and is refused `LIBRARY_OFFLINE` again waits again, whatever `folderGone` says (`waited || goneRef.current`);
  - it waits until the next `openAgain`, so nothing is asked meanwhile.
- **Test:** "of two parts that waited, one answered and one refused again: the reader and the note stay, and the next adoption's state asks for that one again". It checks that nothing is asked between the two states (4 requests, then 5). It failed first: the failure view replaced the reader.

### 3. The unsaved note in the failure view (6191b2a), about 45 product lines
- `reader/AnnotationList.tsx:446-476`: the `NoteDraftKeeper` context.
  - The `NoteEditor` (of the list, and the page note of `useKeyboardMaking`) tells it its text whenever that differs from what is saved, and `undefined` otherwise or when the field goes.
- `screens/Reader.tsx`:
  - `:381-402`: `fail` keeps that text in `unsavedNote`. For "locked" it keeps nothing and clears it.
  - `:460`: a new opening ("Open again") clears it.
  - `:391-396`: the ref is cleared on unmount. The route's "closed" or "locked" end unmounts the screen, so nothing of it stays.
  - `:1008-1013`: the failure view shows, after its sentence and button, the fixed sentence and a read-only `textarea` labelled by it (`aria-labelledby`, value only, not `disabled`, no `data-act`).
  - `:1031`: the provider wraps the open view.
- "Open again" works as today. It does **not** put the text back into an editor, and the text is cleared when the new opening begins (not built, as ruled).
- **`FileChangedError`:** the Reader already has a sentence for it, and it is already shown in this failure: "The file changed while it was being read. Open it again to read it as it is now." (`reader/pdfjs.ts:92, :124`). The test asserts it. Nothing changed. The review's "This PDF could not be opened." for Probe D is not what the code shows.
- **Tests** (a nested describe "the unsaved note shown in the failure view"):
  - "a file that changed (an older copy of the library) … the note's text is shown read-only under the fixed sentence, to copy". It failed first: no such field.
  - "the library closed after the failure view showed the note: the reader ends as closed and the text goes with it". It failed first: no field to begin with.
  - Two guards that passed before and after: "nothing is shown when no note was being written, or the note open was not changed", and "a project locked meanwhile: … nothing of the note is kept on screen".

### 4. The annotation list asks again by itself (3dd1ed0)
- `screens/Reader.tsx:306-320, 553, 578`: a list refused `LIBRARY_OFFLINE` is marked. At the next `openAgain` it is asked again and its error is taken down. Any other failure keeps "Try again".
- **Tests** (describe "the annotation list refused while the folder was gone"):
  - "is asked for again by itself when the adoption's library.state arrives, and shows the annotations". It failed first.
  - "a list that failed for any other reason keeps its “Try again” and is not asked for again by the library's state". A guard: it passed before and after.

### 5. "Lock project" while the folder is gone (b24f5ba)
- **A lock accepted while gone:** the fault does not exist. After the lock, the project is locked, and the collections, sources and review effects skip a locked project (`screens/Library.tsx` `if (!projectId || locked)`). `refresh` therefore reads nothing, and no error is shown. No product change. Kept as a guard: "a lock accepted while the folder is said gone shows the project locked, reads nothing again and shows no error" (no refused request after the lock, no alert, no S6).
- **`projectsLocked`:** `screens/Library.tsx:355-368, 421`. A `library.state` or `source.wait` frame whose `libraryFolder` says `projectsLocked` marks every unlocked encrypted project locked and clears `unlockedHere`. If the selected project is encrypted, what was read from it is forgotten (`forgetDecrypted`, R114). A plain project is untouched.
  - Test: the `it.each` "projectsLocked in %s marks the unlocked encrypted projects locked: Lock project is no longer offered", once with the library's state and once with the folder's own frame. Both failed first.
- **Double click:** it sent two lock requests today, which breaks the house rule. Mended with a ref guard (`:369-370`, `:878-889`); nothing on screen changes. The screen's other `edit` buttons have no busy guard; this one alone was mended, as the brief's parenthesis says.
  - Test: "a double click on Lock project sends one request". It failed first: 2 requests.

### 6. S3a (c60a381)
- `components/SourceWaitNotice.tsx:91`. The quotes are curly, matched to S2's “Switch library”. The number still comes from `GONE_KEYS_KEPT_MINUTES`.
- **Existing test changed (named):** `SourceWaitNotice.test.tsx` "the sentences, word for word (R759 ruling 6)", where the S3a pin has the new sentence. It failed first. The other S3a tests use the constant and pass unchanged.

### 7. "Save note" in a read-only library (0e2b523)
- `reader/AnnotationList.tsx:477, 491-494`: `NoteEditor` takes `readOnlyReasonId`. "Save note" is then `aria-disabled` and `aria-describedby` that sentence.
  - The list passes its `why` (`:396`). The page note passes the keyboard's `${id}-ro` (`reader/useKeyboardMaking.tsx:768`).
  - A press still does nothing (the list's `saveNote` returns on `readOnly`). There is no new sentence.
- **Test** (`reader/AnnotationList.test.tsx`): "a note open when the library becomes read-only: Save note is aria-disabled, described by the read-only sentence, and a press sends nothing". It failed first: `aria-disabled` was null.

### 8. Minor 4 and Minor 7 (6b7b782)
- **Minor 4, existing tests changed (named):** in `routes/library.test.tsx`, "a failed automatic reopen … the look is made once" and "a deliberate close … with no loop". Both now check the count again after a later event (`afterALaterEvent`: one more round trip through the mock service, then the due timers).
  - Proof by mutation (restored): a slow loop (one more look 20 ms after each answer).
  - The first test's old check passes, and its new check fails (`expected 3 to be 2`, line 343). The second test fails at its old check already.
- **Minor 7: no test change was needed.** With point 1, a refused part waits for the next adoption and never resolves at once, so it cannot spin. Proof by removing the gone check from `askOpen` (restored): "LIBRARY_OFFLINE while the folder is NOT said gone ends the document as before" fails at its find limit in 5.3 s ("Unable to find role=heading … PDF not shown"), with no hang.

### Sentences new or changed (word for word)
- S3a: "The projects you had unlocked stay unlocked for 10 minutes. If the folder is not back by then, they are locked, and you will need their passphrases again. To lock them sooner, use “Lock project” on the Library screen or quit the app."
- New, in the Reader's failure view: "The note you were writing was not saved. Copy it from here if you want to keep it."
- Nothing else. S1, S2, S3b, S4, S5, S6, L1, L2 and the order of the notices are unchanged.

### NEEDS A RULING
- **"Open again" clears the kept note text** when the new opening begins: once pressed, the text is gone, whether or not it was copied. Options:
  - (a) accept: the sentence asks to copy it first;
  - (b) keep it until a later failure view, or until the reader ends.
  - **Recommendation:** (a), as ruled ("works as today").
- **The window between the folder's null frame and the adoption's state:** the displayed `folderGone` turns false on the null frame (allowed by ruling 1). A part refused for the FIRST time in that window ends the document, as a refusal before the going is said does.
  - **Recommendation:** list it with the accepted 5 to 10 s window. If it is not accepted, the smallest fix is to let only `library.state` clear the displayed `folderGone` in the route.

### Runs (each file alone, `nice -n 10`; all passed)
- **The reader:**
  - `screens/Reader.test.tsx`: 72
  - `Reader.find`: 25
  - `Reader.firstReads`: 4
  - `Reader.highlights`: 31
  - `Reader.keyboard`: 43
  - `ReaderHandover`: 3
  - `reader/AnnotationList.test`: 39
  - `AnnotationList.find`: 13
  - `routes/reader.test`: 13
  - `routes/reader.find`: 22
  - `routes/reader.firstReads`: 7
- **The notice and the routes:**
  - `SourceWaitNotice.test`: 78
  - `routes/library.test`: 17
  - `App.test`: 19
  - `api/library-error-text.test`: 27
  - `dialogs.r145.test`: 42
  - `reachability.test`: 3
- **The Library screen:**
  - `Library.test`: 61
  - `Library.attachStop`: 22
  - `Library.dismiss`: 4
  - `Library.firstReads`: 18
  - `Library.notices`: 4
  - `Library.reader`: 9
  - `Library.recheck`: 13
  - `Library.zotero`: 15
- **Other screens:**
  - `About.test`: 18
  - `LibraryChooser.lostCreate`: 2
  - `NewProject.outcome`: 26
  - `NewProject.test`: 14
  - `NewRecoveryCode.test`: 12
  - `SourceDetail.firstReads`: 10
  - `WatchedFolders.test`: 66
- **Typecheck:** `@ao/ui` typecheck is clean.
- `lint:css` and `lint:colours` were not run: no CSS was touched.
- The scratch copies `library.tsx.orig` and `Reader.tsx.orig` were made in my own scratchpad folder and removed by exact name.
- No command was refused.

## Second fix round

A fresh implementer, on the coordinator's four rulings on the second look. Branch `r22-u-gone-screens`, from 6b7b782 to head **3c3e97b**: five commits (point 1 has two: the Reader, then the other screens). Not pushed. Only `packages/ui/` changed. No CSS. `git status --short` is empty. Every new test was seen failing first.

### 1. `projectsLocked` is a lock, on every screen (6f807f7, 3c3e97b)
**The Reader** (`routes/reader.tsx`):
- `:153-158, :299`: the route keeps `encrypted` from its own A9 question's last answer (with the project id).
- `:333, :349, :358`: a `source.wait` or `library.state` frame whose `libraryFolder` says `projectsLocked` ends the reader with `end("locked")`, unless the project is known to be plain. It is the same view and clearing as any lock: the screen is unmounted, the handle destroyed, the drafts' Map cleared on unmount, and the unsaved note's text is not kept.
- **Never answered:** a project whose kind the route never learned counts as encrypted. This is the safest thing the route can know, since the frame names no project. The window is narrow: the question is asked at the stream's first state, and `projectsLocked` comes 10 minutes after the going.
- **Tests** (`screens/Reader.test.tsx`, describe "projectsLocked while the folder is gone"), all failing first, except the plain guard:
  - `it.each` ×2 (library.state / source.wait), "an encrypted project: projectsLocked … ends the reader as locked, and nothing it decrypted stays, the note's text included". It checks: "Project locked"; `destroy`; no canvas; no "Words of page" and no note text anywhere, in the page text or in any field's value; no request at the later adoption.
  - "a project that is not encrypted: projectsLocked changes nothing in the reader". Passed before and after.
  - "a project whose kind the reader never learned … counts as encrypted".

**The other screens.** Each row says what the screen shows of an encrypted project and what happens at `projectsLocked`.

| Screen | What it shows | At `projectsLocked` |
|---|---|---|
| Library screen: source list and search results, collections, tags, work lines | the project's decrypted content | Already cleared. `markGoneLocked` (`screens/Library.tsx:355-368`, called at `:421`) marks the project locked; `forgetDecrypted` (`:332-343`); everything is under `project && !locked` (`:1143`, `:1221`). |
| SourceDetail and its edit form, with the media player | the source's details | Already unmounted: `screens/Library.tsx:1330-1334`, inside `:1221`. |
| Reader | pages, text, annotations, note | **Mended** (above). |
| Fieldwork | participants' details, places, notes, likely pairs | **Mended** in its route: `routes/governance.tsx:93-98` marks the encrypted projects locked. `projectLocked` then follows, and Fieldwork's own lock (`screens/Fieldwork.tsx:218-228`, R773 I3) clears pairs and details. |
| Governance form | the automatic-transcription section and retention | **Mended** by the same route change: `projectLocked` hides them (`GovernanceSettings.tsx:359, :464, :527`). |
| Watched folders | folders and collection names | **Mended**: `screens/WatchedFolders.tsx:437-439` takes the frame as a 423 (`markLocked`, `:303-311`), unless the project is known plain. |
| Find and acquire | the project's queue (references, records) | **Mended**: `screens/FindAcquire.tsx:623-625` passes `lockedWhileGone` to the queue; `:1172-1174` and the subscriber call `markLocked` (`:1506-1517`) unless the project is plain. |
| Transcript viewer | transcript, recording, title | **NOT mended** (NEEDS A RULING 1). Its stream (`TranscriptViewer.tsx:576-583`) reads only `job.progress`; its lock (`:245-250`, view `:702-728`) comes only from a 423. It knows nothing of encryption. |
| Review queue (`/import/review`) | the import's records | **NOT mended** (ruling 1). It has no event stream; `forget()` (`screens/import/ReviewQueue.tsx:552-575`) comes only from a 423. |
| Import wizard (report, recent imports) | file names, titles | **NOT mended** (ruling 1). It has no lock handling (`ImportWizard.tsx:152, :217`); only StepRun has a stream. |
| Audit log | events, including sealed reasons read decrypted (`api/governance.ts:134`) | **NOT mended** (ruling 1). It has no lock way at all, even for an ordinary lock, and the route listens only on the Governance and Fieldwork paths (`routes/governance.tsx:71`). |
| Capture | the capture queue and work lines | **NOT mended** (ruling 1). Its own lock (`Capture.tsx:1037`, `:1097`, `:1396`) hides only the work lines and keeps the queue; `CaptureProject` has no `encrypted` (`api/capture.ts:113-118`). |
| Zotero, Search sources, Your library, Tools, Appearance, About, Extension, Move library, Missing files | app settings, Zotero's own data | Nothing from a project is decrypted. Nothing to do. |

**Tests for the mended screens** (each failed first on its encrypted case):
- `routes/governance.test.tsx`: `it.each` ×2 "FR-795: projectsLocked in %s while Fieldwork is open: the encrypted project counts as locked, its likely pairs go at once". The projects and records are refused 503 meanwhile.
- `screens/WatchedFolders.test.tsx`: `it.each` ×2 "FR-795: projectsLocked in %s shows an encrypted project as locked; a plain one is untouched".
- `screens/FindAcquire.test.tsx`: `it.each` ×2 "FR-795: projectsLocked in %s shows an encrypted project as locked and its queue goes; a plain one is untouched".

### 2. The sentences (b0ff507)
`components/SourceWaitNotice.tsx:90-96`. The number still comes from `GONE_KEYS_KEPT_MINUTES`. The curly quotes are U+201C/U+201D, as before.
- **S3a:** "The projects you had unlocked stay unlocked for 10 minutes. If the folder is not back by then, they are locked and you will need their passphrases again. Text you are typing in them cannot be saved until the folder is back, and it is lost when they are locked: copy it somewhere else if the folder may be away for longer. To lock them sooner, use “Lock project” on the Library screen or quit the app."
- **S3b:** "The projects you had unlocked were locked, because the folder was gone for more than 10 minutes; you will need their passphrases again."
- **Existing test changed (named):** `SourceWaitNotice.test.tsx` "the sentences, word for word (R759 ruling 6)", the S3a and S3b pins. It failed first. No other test pins them.

### 3. A refusal that arrives late does not end the document (dcfe0ff)
- `routes/reader.tsx:345-349`: a `source.wait` frame sets `folderGone` only when it says gone; it never clears it. Only `library.state` clears it (`:354-356`).
- `routes/reader.tsx:159-160, :355, :359-362`: `openAgain` moves only at the change from gone to back (`goneSaid`). The flag is kept through a lost stream, and a state of a healthy library asks for nothing (the second look's Minor 4).
- `screens/Reader.tsx:305-308` (`openAgainNow`) and `:444-469` (`askOpen`): each request remembers whether the folder was said gone when it was SENT and the adoption heard then.
  - A `LIBRARY_OFFLINE` refusal of a request sent while gone, or before the latest adoption, is not a failure.
  - With an adoption heard since it was sent, the request is asked again at once, ONCE. Otherwise, or when it is refused again, it waits for the next adoption. Nothing spins.
  - The old rule, "said gone at the refusal", still holds.
- **Tests** (describe "a refusal that arrives late"; the later part's answers are held by the test). All three failed first.
  - "the folder gone, then its null frame, then the refusal of a part asked for while it was gone: the reader and the note stay, and the part is asked for again at the adoption" (probe I).
  - "a refusal handled just after the adoption's state, of a part asked for before it: asked for again at once, once, then handed over".
  - "no spin: the part asked for again at once and refused again waits for the next adoption; a library.state of a healthy library asks for nothing".
- **Existing test changed (named):** "of two parts that waited, one answered and one refused again: … the next adoption's state asks for that one again". The folder is now said gone (`GONE_STATE`) before its second `OPEN_STATE`, since only the change from gone to back is an adoption. Without that line it fails under the new rule (checked, then restored).

### 4. The unsaved note in the failure view (b2cebb1)
- **Order:** `screens/Reader.tsx:1008-1018`. The fixed sentence and the text now come right after the view's own sentence (and the availability mark), BEFORE the password form, "Go to the library" or "Open again", in reading and tab order.
- **Kept until a document opens again:** `:401-405` (`fail` keeps what is shown when no new draft came) and `:499` (cleared only when a document is open). "Locked" still clears it.
- **Two editors.** They cannot both be open at once: one note at a time (R240 d). See `reader/AnnotationList.tsx:89-91`, the list's `edit` refusing at `:946-951`, and `reader/useKeyboardMaking.tsx:465`. Even so, the keeper no longer rests on that: `NoteDraftKeeper` now takes `(editor, text)` (`AnnotationList.tsx:446-454, :466-474`), and the screen keeps a Map (`Reader.tsx:391-399`). Each changed draft is shown in its own read-only textarea under the one sentence.
- **Tests:**
  - New: "the text is kept until a document has actually opened again: an Open again that fails shows it again; one that opens lets it go".
  - New (`reader/AnnotationList.test.tsx`): "each note editor tells the draft keeper its own changed text under its own key; another editor never wipes it".
  - **Existing test changed (named):** "a file that changed (an older copy of the library) ends the document with its own sentence, and the note's text is shown read-only under the fixed sentence, to copy". Its order check now expects the text and the sentence BEFORE "Open again", in DOM and tab order. It failed first.
  - All three failed first.

### Sentences new or changed (word for word)
- S3a and S3b, as above.
- Nothing else is new. The failure view's "The note you were writing was not saved. Copy it from here if you want to keep it." is unchanged, and so are S1, S2, S4, S5, S6, L1, L2 and the order of the notices.
- No existing test asserted that the Reader stays after `projectsLocked`.

### NEEDS A RULING
1. **Five screens are not mended for `projectsLocked`:** Transcript viewer, Review queue, Import wizard, Audit log, and Capture (see the table). None of them can know whether its project is encrypted without a new read, and three have no event stream.
   - Adding `GET /projects` or a stream to each changes every one of their tests' request lists (MSW refuses unhandled requests).
   - Locking them all whatever the project would show "This project is locked" for a plain project.
   - The Audit log has no lock way even for an ordinary lock; Capture's own lock keeps its queue.
   - **Recommendation:** one small in-memory signal that the app's notice (`SourceWaitNotice`, which hears every frame) raises on `projectsLocked`, carrying nothing. Each of these screens subscribes. A screen that knows its project is plain ignores it; one that does not know takes its own lock path (the Transcript viewer's keeps unsaved edits hidden, as its lock does today). The Audit log and Capture would also need a lock way. One commit per screen, in a later round.
2. **The Reader counts a project it never learned the kind of as encrypted** (point 1). Accept, or end it as "closed" instead.
3. **Point 1 is two commits** (the Reader, then the other screens), not one.

### Runs (each file alone, `nice -n 10`; all passed)
- `screens/Reader.test`: 80
- `routes/reader.test`: 13
- `reader/AnnotationList.test`: 40
- `AnnotationList.find`: 13
- `Reader.firstReads`: 4
- `Reader.find`: 25
- `Reader.highlights`: 31
- `ReaderHandover`: 3
- `Reader.keyboard`: 43
- `routes/reader.firstReads`: 7
- `routes/reader.find`: 22
- `App.test`: 19
- `SourceWaitNotice.test`: 78
- `routes/governance.test`: 29
- `governance.firstReads`: 37
- `WatchedFolders.test`: 68
- `FindAcquire.test`: 244
- `SearchSources.test`: 42
- `dialogs.r145.test`: 42
- `@ao/ui` typecheck: clean.
- The scratch copy `u2-Reader.test.tsx.orig` was made in my own scratchpad and removed by exact name. No command was refused.

## Third fix round

A fresh implementer, on the coordinator's ruling (R802): one gate at the app's shell. Branch `r22-u-gone-screens`, from 3c3e97b to head **d455950** (one commit). Not pushed. Only `packages/ui/` changed. No CSS. Product lines: 91 added, 6 removed (App.tsx, SourceWaitNotice.tsx, the new api/projectKinds.ts, comments included). `git status --short` is empty.

### What was built
- **The record** (`src/api/projectKinds.ts`, new):
  - `:10` a `WeakMap` keyed by the app's client: the library id it was filled in and a Map of project id → `encrypted` (`null` when an answer did not say). Nothing else, page memory only.
  - `:14-33` `withProjectKinds(client)`: the app's client with `request` wrapped. Every answer of `GET /projects` that passes through it fills the record; this covers every existing caller (the Library screen, `governanceApi`, `captureApi`, `importApi`, the Reader route), with no new read. A successful `POST /libraries`, `/libraries/open`, `/libraries/reconnect` or `/libraries/close` empties it. Not `async`: a bad path still throws before anything is sent.
  - `:36-41` `noteLibraryState`: a `library.state` with `open: false`, or with another `libraryId` than the record's, empties it; the same library (the folder back, adopted again) keeps it.
  - `:48-52` `mayBeEncrypted(client, projectId)`: the project's own kind when known; otherwise true unless the record is non-empty and every project in it is known plain.
- **The store's signal** (`components/SourceWaitNotice.tsx`): `:153, :163` an optional `onProjectsLocked(locked)` prop; `:324-325` it is told `shownFolder?.projectsLocked === true` (the same condition under which S3b is said, so it ends at `open: false`, at a state without it, and when a refused or ended stream clears everything, as the notice already does); `:232` each `library.state` goes to `noteLibraryState`.
- **The gate** (`App.tsx`):
  - `:85` the five paths: `/transcript`, `/import/review`, `/import`, `/audit`, `/capture`.
  - `:87-91` `routeFor` (same signature) now returns `<Shell>`.
  - `:93-115` `Shell` keeps the notice's `projectsLocked`. While it holds, and the path is one of the five, and `mayBeEncrypted(client, projectInQuery(search))`, the screen is replaced (unmounted) by the Reader's locked view, reused: `ReaderStateView` with `READER_STATES.locked` ("Project locked" / "This project is locked. Unlock it in the library to read its files."), `focus` (the heading takes the focus as in the Reader), and `LibraryLink` ("Go to the library", to the project's library address, or `/` with none). "Back to library" stays above it, as before. When the signal ends, the screen is mounted afresh.
  - `:124` `App` wraps its client with `withProjectKinds`.
- **No new sentence.** No sentence changed.

### How each screen's project is known
| Screen | How its project is chosen | What the gate uses |
|---|---|---|
| Transcript viewer | `?project=&source=`, both required (`routes/transcript.tsx:18-28`). | The address's project. |
| Review queue | `?project=` (with or without `&batch=`/`&source=`). Without a project, `ReviewRoute`'s own picker chooses one IN PLACE, and the address is not changed (`routes/import.tsx:176-182`). | The address's project; none named counts as not known. |
| Import wizard | `?project=` is only its first choice. Without one, it takes the first unlocked project (`ImportWizard.tsx:152`). Its picker changes the project IN PLACE (`:134-137, :361-362`). The run and report put it in the address (`:293`). | The address's project; none named counts as not known. |
| Audit log | `?project=`; the picker navigates (`routes/governance.tsx:209`). | The address's project; none named counts as not known. |
| Capture | `?project=`; the picker navigates (`Capture.tsx:1479`). | The address's project; none named counts as not known. |

The record is filled when the person passes through the Library screen (which lists the projects), and by the Audit log's, Capture's and the Import wizard's own lists. The Transcript viewer and a Review queue reached directly with no list read before find the record empty, so the gate closes them (the safe side).

### Tests (all seen failing first except where said)
`src/App.lockGate.test.tsx` (new, 29 tests). It renders the real `App`: the Library screen first (it reads the list, as for a person), then the screen. One `/events` handler pushes frames to every open stream.
- For each of the five, `describe.each`:
  - `it.each` ×2 "an encrypted project: a projectsLocked frame in library.state / source.wait replaces the screen by the locked view, and nothing of it is left". It checks the heading, the sentence and the link's `href`, that `document.activeElement` is the heading, the screen's text absent from the page, the typed value in no field, and no `audio`/`video` element. **Failed first.**
  - "a plain project: projectsLocked changes nothing, and what was typed stays": the segment's text, a ticked row, the folder path, the links field (the Audit log has no field until a dialog opens, so its event's text stands in). A guard: it **passed before and after**.
  - "a project whose kind was never learned: the gate closes it": the list does not say that project's `encrypted`. **Failed first.**
  - "the gate lifts when the library's state no longer says projectsLocked: the screen is shown again, freshly mounted": the locked view goes, the content is back, and the typed value is not. **Failed first.**
- "the gate's own reach":
  - "a screen whose address names no project: closed while a project may be encrypted, its way back to the library naming none". **Failed first.**
  - "every project known plain and no project in the address: the screen is not touched". Guard, passed before.
  - "a screen that is not one of the five is not touched". Guard, passed before.
  - "the gate and its record send no request: a plain project's screen at the frame, and an encrypted one's in its place". It logs every request (MSW `request:start`). The log is unchanged at the frame and at the navigation to the encrypted project, whose screen is never mounted. **Failed first** (no locked view).

`src/api/projectKinds.test.ts` (new, 9 tests). It was written after the module, and each test was then seen failing on a mutation of a scratch copy (kept in my scratchpad, restored, and removed by name):
- With no filling: "is filled from the project list's answer…", "every project known plain…", and "is kept through a state of the same library" all fail. So does the `async` wrapper's "a bad path still throws before anything is sent…".
- With no emptying: "is emptied by" ×4 fail (a closed state, another library's state, the app's own close, the app's own open).
- "knows nothing before a list was answered" is a guard of the default and passes under both.

No existing test was changed.

### NEEDS A RULING
1. **A picker that changes the project in place** (Import wizard, and the Review queue's picker when no project is named): the gate sees the address's project, not the one picked. A person at `/import?project=<plain>` who picks an encrypted project in the wizard's own list keeps that screen, with its recent imports, through `projectsLocked`. The same holds on `/import/review?project=<plain>&batch=…` after picking another project there.
   - Options: (a) treat these two paths' project as never known, so they close whenever any project may be encrypted (this breaks "a plain project is not touched" for them); (b) the pickers write the project into the address with `replace`. This is a change in the two screens, and the wizard is keyed on the address (`routes/import.tsx:43`), so it would remount at a pick unless the key is changed too; (c) accept and list.
   - Recommendation: (b), in a later round, one commit per screen.
2. **A refused or ended notice stream lifts the gate.** That is the notice's own rule: everything is cleared and said again by the next stream. The screens then mount and are refused 503 while the folder is gone, and the next stream's `library.state` closes them again. Accept, or keep the gate shut until a `library.state` says otherwise.

### Not as the brief expected
- The record is filled in a wrapper of the app's client (`withProjectKinds`), not in each of the five API functions that read `GET /projects`. Every list answer passes through it, so one place covers all of them, the Reader route's own read included.
- `routeFor` with a client that was not wrapped (some tests) has an empty record. It is only consulted while `projectsLocked` is said.

### Runs (each file alone, `nice -n 10`)
- `App.lockGate.test`: 29 passed. `api/projectKinds.test`: 9. `App.test`: 19. `SourceWaitNotice.test`: 78. `reachability.test`: 3.
- `routes/reader.find`: 22. `routes/reader.test`: 13. `routes/tools`: 10. `routes/transcript`: 4. `routes/import`: 19. `routes/governance`: 29. `governance.firstReads`: 37.
- `About`: 18. `NewProject.outcome`: 26. `SearchSources`: 42. `YourLibrary`: 60. `ZoteroSync`: 62. `WatchedFolders`: 68.
- `FindAcquire`: 244. On its first run, one test failed: "FR-795: projectsLocked in the library's state …", a test that renders `FindAcquire` directly, not through the shell. It passed alone and on a whole-file rerun (244 passed), so it was the load.
- `TranscriptViewer`: 80. `TranscriptViewer.firstReads`: 12. `AuditLog`: 20.
- `ReviewQueue`: 130. `ReviewQueue.firstReads`: 19. `ReviewQueue.look`: 18. `ReviewQueue.lookUp`: 31. `ProjectReviewQueue`: 26.
- `ImportWizard`: 64. `ImportWizard.firstReads`: 20. `StepReport`: 25. `StepScan`: 3. `StepSource.shell`: 7.
- `Capture`: 114. `Capture.firstReads`: 15.
- `@ao/ui` typecheck: clean.
- No command was refused.
- **Rulings on the open points (commit after d455950, see `git log -1`):** ruling 1, option (a). `App.tsx` Shell: for `/import` and `/import/review`, the gate passes no project to `mayBeEncrypted`, so these two screens close at `projectsLocked` unless every project in the record is known plain. Ruling 2 (a lost or refused notice stream lifts the gate) is accepted, and one comment at the gate says why.
- **Tests:** CHANGED (named): "a plain project: projectsLocked changes nothing, and what was typed stays" is now "a plain project in a library whose projects are all plain: …". For the two picker screens it runs with a list where every project is plain. NEW, per screen: "the address names a plain project and an encrypted one is in the library: …". For the two picker screens it expects the screen closed; it failed first on both. For the other three it expects the screen untouched; it passed before and after.
- **Runs (each file alone):** `App.lockGate`: 34 passed. `App.test`: 19. `routes/import`: 19. `ReviewQueue`: 130. `ReviewQueue.firstReads`: 19. `ReviewQueue.look`: 18. `ReviewQueue.lookUp`: 31. `ProjectReviewQueue`: 26. `ImportWizard`: 64. `ImportWizard.firstReads`: 20. Typecheck clean.

## Fourth fix round

On the coordinator's rulings on the third look (`task-R22-u-review3.md`). Branch `r22-u-gone-screens`, from ece2730 to head **66ae83b**: eight commits, one per point. Not pushed. Only `packages/ui/` changed. No CSS. No researcher-visible sentence was added or changed. `git status --short` is empty. Every new or strengthened test was seen failing, either first or under the named mutation.

### 1. The Reader's "locked" end keeps no title (0c2d068)
- **The fix:** `routes/reader.tsx:266-275`. `end()` now drops what was loaded of the source (`title: ""`, `files: []`) at a "locked" end. This covers `projectsLocked` and the route's own question, the same view. The h1 is then "Reader".
- **The "closed" end:** it does the same, unless the project is known plain (the last answer to the A9 question said `encrypted: false`), because a close locks every encrypted project. For a plain project it keeps the title, as today. "gone" is unchanged.
- **Tests** (`screens/Reader.test.tsx`), all failing first:
  - The two `projectsLocked` rows now also check that the source's title is nowhere and that the h1 is "Reader".
  - New: "a lock found by the route's own question leaves no title of the source: the heading is Reader".
  - New: "the library closed: the title goes for a project not known plain, and stays for a plain one".
- **Found, not built:** a 423 refused by the screen while reading (A11: `endLocked`, the screen's own failure view) leaves the route's h1 with the title. The route is not told. The ruling named the route's ends; this one needs its own.

### 2. Find and acquire forgets the collections (0c0f4a8)
- **The fix:** `screens/FindAcquire.tsx:597, :625-634, :708`. On the frame, when the project shown is not known plain (`shownPlain`, from the list's `encrypted === false`), `setCollections(undefined)` and `setCollectionId("")`, as the screen's own reset does.
- **Test:** the existing "FR-795: projectsLocked in %s …" now waits for the option "Chapter 1" before the frame. It checks that the option is gone for the encrypted project and kept for the plain one. Both rows failed first.
- A mutation that drops the plain check fails the plain half.

### 3. (Minor 3) The plain guard anchors on a handled event (57ded75)
- In the same test, the plain branch's 50 ms timer is gone. While the folder is gone, the queue's reads are held unanswered (released at the test's end). A `find.progress` event is pushed after the frame on the same stream, and the test waits until the read it asks for is sent.
- Under the mutation "every project is locked at the frame", both rows fail. A first version, whose read answered, did not fail, because the answer undid the lock. That is why the reads are held.

### 4. (Minor 1) The record belongs to one library (d83838b)
`api/projectKinds.ts`:
- **The record:** a generation per client (`:10-34`). `changed()` moves it on and forgets the kinds. Each request takes the generation when SENT (`:41`). A list answered after a later change is dropped.
- **Kinds learned before any state:** dropped at the first state (`:65-76`), so a record with no library is never "the same library". A list still out at that first state is kept when it comes: no change of library was heard.
- **Another library's state:** starts the record afresh. So do `open: false` and the app's own open, create, reconnect or close.
- **Tests:**
  - `api/projectKinds.test.ts`: "a list answered before any state, then another library's state: nothing of the first list is kept"; "a list sent before another library was opened and answered after it: dropped". Both failed first.
  - `App.lockGate.test.tsx`: "kinds learned before any state let no gated screen of the library then said through". The streams open with no state, the Library screen's plain list is answered, then a `projectsLocked` state of another library comes, and the Transcript viewer closes. It failed first.

### 5. (Minor 2) Only `library.state` clears `folderGone` (292c057)
- **Test:** "a part sent between the folder's null frame and the adoption's state, and refused: the reader and the note stay" (`screens/Reader.test.tsx`, "a refusal that arrives late").
- It passes on the code. With the old clearing put back on a `source.wait` frame that says nothing is gone, it fails ("Open again" view shown). Then restored.

### 6. (Minor 4) The gate's Capture case has content (6525e93)
- **The case:** it serves one finished capture (`GET …/captures`, `…/captures/q1`) whose address is "https://video.example.org/harbour-master-letters". The case's content is that address.
- **Mutation:** the screen kept mounted under the locked view. Both encrypted Capture rows fail on that address.

### 7. (Minor 5) The gate's locked view has an h1 (74c9c8f)
- **The view:** `App.tsx:86-93, :118-119`. The h1 is the screen's own heading, without anything of the project: "Transcript", "Review queue", "Bulk import", "Audit log", "Capture". These are existing words. `main` is labelled by it, and "Project locked" stays the h2, which takes the focus as before.
- **Test:** the encrypted rows now check the h1 and the main's name. All ten failed first.

### 8. (Minor 7) Watched folders forgets its collections (66ae83b)
- **The fix:** `screens/WatchedFolders.tsx:315`. `markLocked` also does `setCollections([])`.
- **Test:** "FR-795: projectsLocked forgets the project's collections as well". The add dialog offers "Interviews". After the frame the project is locked. After an unlock whose read of the collections is held, the add dialog offers no "Interviews". It failed first.

Minor 6 was not built, as ruled.

### Runs (each file alone, `nice -n 10`, foreground)
- `screens/Reader.test`: 83. `routes/reader.test`: 13.
- `screens/FindAcquire.test`: 244. `screens/WatchedFolders.test`: 69. `screens/Capture.test`: 114.
- `App.lockGate.test`: 35. `api/projectKinds.test`: 11. `App.test`: 19. `SourceWaitNotice.test`: 78.
- `@ao/ui` typecheck: clean.
- One run of `Reader.test` during point 1 failed a `projectsLocked` row with "Controller is already closed". That is the test's own stream helper, sending on a stream the ended reader had cancelled. The test passed alone, and the full file passed twice after.
- Scratch copy `u4-FindAcquire.test.tsx.full`: made in my scratchpad and removed by name. No command was refused.
- **Ruling on the open point (the screen's own 423), commit after 66ae83b, see `git log -1`:** built as "the screen tells the route". `screens/Reader.tsx` has a new `onLocked` prop, called from `fail()` whenever the state is "locked". `routes/reader.tsx` passes `lockNow`, set beside `askNow` in the watching effect, which calls `end("locked")`. So the route's own locked view replaces the screen, with the same heading, sentence, link and focus, and the title and files are dropped.
- **Test:** "a part of the file answered 423 while reading: Project locked, the heading reads Reader, and the title is nowhere". It failed first: the h1 was still the title. Runs: `screens/Reader.test`: 84. `routes/reader.test`: 13. `routes/reader.find`: 22. `routes/reader.firstReads`: 7. Typecheck clean.
