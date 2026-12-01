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
