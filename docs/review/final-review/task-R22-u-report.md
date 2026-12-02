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
