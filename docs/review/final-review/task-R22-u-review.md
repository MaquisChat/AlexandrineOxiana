# R22 task U review — "a library folder that is gone", the screens (FR-795, R796 rulings 19, 20 I1, 21)

Worktree `.claude/worktrees/kg-2`, branch `r22-u-gone-screens`, range a9ebdbf..eb87c3f. `git status --short` empty at the end; every probe removed, every mutated file restored.

## Verdict: READY WITH FIXES

## Important

**I1. The Reader re-asks its waiting ranges on the `source.wait` frame `{ libraryFolder: null }`, which the service sends inside `adopt`, before the carried keys can be handed over. For an encrypted project this ends the reader as "locked" and loses the note. NEEDS A RULING 1 names only the other path (`GET /projects`).**
- Where: `routes/reader.tsx:322-326` (any `source.wait` frame with `libraryFolder` sets `folderGone`); `screens/Reader.tsx:295-300` (the release on false). On the service side, `apps/library-service/src/state.ts:1036-1040`: `adopt` sets the session, then `publishLibraryFolder()` (null), then `activate`. Ruling 16 hands the carried keys over only AFTER the adoption.
- What happens: in the S3a case (keys kept, the folder back in time), the range is asked again while the project is still locked in the new session. The answer is 423, and A11/A7 end the reader as "This project is locked." The `AnnotationList` and its `NoteEditor` are unmounted with the text. That is exactly the case S3a promises will come through intact.
- How I know: by reading. Probe B (below) shows that the null frame alone triggers the re-ask before any `library.state`. Task G's order is not on this branch, so I could not run the full path.
- Smallest fix, one of:
  - (a) the screen releases the waits only on the adoption's `library.state` (not on `source.wait` null), and task G's ruling-1 order (state published after the hand-over) then covers both paths;
  - (b) a 423 within the first moments after a gone→back flip waits for the route's A9 answer instead of ending.
- Extend NEEDS A RULING 1 to this path either way, so that task G does not fix one path and leave this one.

**I2. After the reopen, any failure of a range that waited ends the document and unmounts the note editor, so the typed text is lost.** This covers an older copy of the library (a different file length), a file missing from that copy, and a range refused again.
- Where: `screens/Reader.tsx:396-409` and `:439-444`.
- What happens: the waited range is asked again and fails (`FileChangedError`, 404, or a second 503 just after the flip). The handle fails, and "PDF not shown / This PDF could not be opened." with "Open again" replaces the reader. The `NoteEditor` goes with its text.
- How I know:
  - Probe D (older copy, `content-range …/8192`): state "PDF not shown…", editor gone.
  - Probe E (two ranges waiting, one answered and one refused again): the same.
- Context: the class predates this task (any range failure always unmounted the note). But ruling 21's stated point ("the note's text must survive") does not hold through the reopen in these cases, and the brief asked about the older copy.
- Smallest fix: list it under FR-795 for a ruling, or keep the note's draft above the failure view (e.g. lift the open draft into the screen and show it read-only in the failure view so that it can be copied). Also, "This PDF could not be opened." is a misleading sentence for a file that changed.

## Minor

1. **A failed reopen makes extra requests and briefly shows the wrong failure view.**
   - What happens: the service publishes `source.wait {libraryFolder: null}` and then `library.state {open:false}` (`state.ts:2429-2430`). When the frames arrive in separate chunks:
     - the waiting ranges are asked again for a library that is closed;
     - "PDF not shown / This PDF could not be opened." shows before "Library closed" replaces it.
   - How I know: Probe B. After the null frame, `lateAsked` went from 1 to 2 and the h2 read "PDF not shown". Then the `open:false` frame gave "Library closed".
   - The note is lost either way, since the library closed.
   - Fix: the same as I1 (a), so that only `library.state` releases the waits.
2. **The library reopened read-only (another device holds the lock): "Save note" does nothing and says nothing.**
   - What happens: the range is asked again and the note and focus are kept (Probe C). But "Save note" sends no request and shows no alert or status. `AnnotationList.tsx:959` returns silently, and the button is not even `aria-disabled` (`:478`). Only the panel's general read-only sentence is on screen.
   - This was already the behaviour before this task, and this task now leads to it.
   - Fix: when `readOnly`, give "Save note" `aria-disabled` and `aria-describedby` pointing at the read-only sentence.
3. **`routes/library.tsx:150-154` `closed()`: a deliberate close now waits for a look before the chooser appears.**
   - What happens: a slow `GET /libraries` shows "Connecting to the library…", and then `SERVICE_NO_ANSWER` with "Try again", where the chooser used to come at once. A failed look gives the chooser.
   - By reading, two things are already handled:
     - A stale answer cannot overtake a choice, because the loading view offers no choice.
     - A double `open:false` aborts the first look (the effect's clean-up), so only one answer is applied.
   - This is acceptable, but it is not named in the report.
4. **`routes/library.test.tsx`, "the look is made once, with no loop".** `expect(seen.asked).toBe(3)` is checked right after the chooser's buttons appear. A slow loop (one look per answer, each taking longer than the chooser's read) would still pass. Add a second check after one more tick, or after a later event.
5. **The S3a/S3b number.** "1 minutes" and "Infinity minutes" are possible (the report says so). With `GONE_KEYS_KEPT_MINUTES = 0`, the service would never send `projectsKept`, so that case is harmless. Agreed: the sentence needs another look under (a) or (c).
6. **"Lock project" (report point 4).**
   - The facts are confirmed:
     - `screens/Library.tsx:857-870`: the button is `disabled={!project}` only, and does not read `readOnly`.
     - `locked` (`:300`) comes from the last project list, which still says `unlocked: true` while gone.
     - `edit` (`:736-741`) sends `POST /projects/:id/lock`.
   - If the service accepts the lock:
     - `markLocked` (`:346-352`) turns the project locked, so the screen shows its unlock view.
     - `refresh` re-reads the lists, which are refused with S6, so S6 is shown as the screen's error.
     - Unlocking is refused with S6 until the folder is back.
   - The button has no busy guard, so a double click sends two lock requests. This was already so, and lock is idempotent.
   - After `projectsLocked`, the control is still offered for a project already locked (as the report says).
7. **The test of the `askOpen` gone check fails by hanging, not by failing.**
   - The mutation: remove `!goneRef.current` from `Reader.tsx:405`.
   - What happens: test 3 does not fail cleanly. The waits resolve at once, the retry loop spins on 503s, and the run hung past 600 s until I stopped it.
   - The test does catch the mutation, but a bound on the retries (or one `await folderBack` per flip) would make such a regression fail visibly rather than freeze.

## The report's points
- **NEEDS A RULING 1:** the facts are correct (`routes/reader.tsx:262-264`, end("locked") on `unlocked:false`). The ruling is incomplete: see I1.
- **NEEDS A RULING 2:** agreed. Reopening the handle would unmount `AnnotationList`. Each range asked again is checked against the file's length (Probe D confirms the check, and that the check loses the note).
- **NEEDS A RULING 3:** agreed. A 503 before the gone frame ends the document as today. That is the same window as ruling 6.
- **NEEDS A RULING 4:** agreed by reading. The annotation list's "Try again" does not ask again after the reopen.
- **"Not as the brief expected":** both facts are correct.

## What was checked and held
- **S3a and S3b:** character for character against ruling 19, with straight apostrophes, no curly quotes, and the semicolon and colon as written. The number comes from the constant.
- **Never both:** a frame with both keys says S3b.
- **The order of the notices:** S1, S2, S3a/S3b, S4, S5 is unchanged.
- **S1, S2, S4, S5, L1 and L2:** their pins are untouched.
- **S3a → S3b in place:** the same `role="status"` element, and one history entry.
- **Leaving the reader while a range waits** (Probe A, with `destroy` aborting the transport as the real `openPdf` does at `pdfjs.ts:300`):
  - no later request;
  - no unhandled rejection;
  - the wait ends with an AbortError, which the transport's `#load` swallows.
- **A different library at the place (S5), then the right one** (Probe F): no request while S5 is said; one re-ask after the right one; the note is kept.
- **`folderGone` through a lost stream:** a stale true lasts only until the next stream's first `library.state`. The service's `libraryState()` (`state.ts:2129-2168`) always carries the current `libraryFolder`, including during the quiet close (`goneReopen`), so nothing flips early from `library.state`.
- **Other editors while gone or after S3b:** in each case the text stays on screen and selectable (none of the fields is `disabled`), so it can be copied.
  - `SourceDetail`'s edit form: its inputs are not disabled, only Save is (`SourceDetail.tsx:577-591`). A failed refresh keeps `file`, so the form stays.
  - `TranscriptViewer`: `readOnly={saving}` only.
  - `Fieldwork` notes: the field is never disabled.
  - The Reader's `NoteEditor`: kept, as Probes A, C and F show.
- **The house rules:** no CSS or colour was touched; no outside text is new; focus is asserted through `document.activeElement`.

## Mutations (each restored)
| Commit | Mutation | Result |
|---|---|---|
| 0551aa0 | Prefer S3a when both keys are set (`projectsKept ? S3A : S3B`) | 1 failure ("never both" row) |
| ea9a0ba | `onClosed={chooser}` restored | both new tests fail |
| eb87c3f | The waits are never released | tests 1 and 2 fail |
| eb87c3f | `!goneRef.current` removed from `askOpen` | test 3 hangs (Minor 7) |

Runs (single files, `nice -n 10`):
- `SourceWaitNotice.test.tsx`: 78 passed.
- `routes/library.test.tsx`: 17 passed.
- `screens/Reader.test.tsx`: 63 passed.
- `routes/reader.test.tsx`: 13 passed.

Real timers: none in the new tests beyond `waitFor`. "Nothing asked again meanwhile" (Reader test 1) and `seen.asked === 3` (Minor 4) are assertions that something "has not happened yet", and could miss a slow regression.

## Not checked
- Task G's order of the hand-over against the adoption frames (I1). It is not on this branch.
- What a screen reader actually announces for the in-place S3a → S3b change (only the DOM history was checked).
- WebKit's (Tauri's) copy and selection behaviour in the fields, and real pdf.js waiting on a range for minutes (the tests use a stand-in handle).
- The other existing test files the report lists (App, Reader.find/highlights/keyboard, ReviewQueue, …): I did not rerun them.

## Second look (fix round eb87c3f..6b7b782)

`git status --short` is empty at the end. Every probe was removed and every mutated file restored.

### Verdict: READY WITH FIXES

### Important

**SL-I1. A first `LIBRARY_OFFLINE` refusal can still arrive between the folder's null frame and the adoption's state, and it ends the document. Make the smallest fix.** This is the fix round's NEEDS A RULING (b).
- Where:
  - `routes/reader.tsx:330-334`: `source.wait` null turns the displayed `folderGone` false.
  - `screens/Reader.tsx:445`: a first refusal with `goneRef` false throws.
- The new session answers the requests that *arrive* in the window. But a request that was *sent and refused* while the folder was gone travels on its own HTTP connection, and the null frame comes on the event stream. The client can handle that refusal after it has handled the null frame. Nothing in the service orders the two, so I cannot rule this out.
- Probe I: the folder gone, then the null frame, then a refusal → "PDF not shown". The note now survives as the unsaved text, but the document ends.
- The smallest fix, as ruled: only `library.state` clears the route's `folderGone`.
- Even then, the same race remains for a refusal handled after the adoption's state. A fuller fix: in `askOpen`, remember `openAgain` and `goneRef` at the time the request was SENT. A refusal of a request sent while gone, or sent before the last `openAgain`, is asked again at once (once) if `openAgain` has moved since; otherwise it waits.

**SL-I2 (needs a ruling). After `projectsLocked`, the Reader of an encrypted project keeps showing what it decrypted.** The drawn pages, the page text, the annotation list and the open note stay on screen for as long as the folder stays gone.
- Where: the route reacts to `projectsLocked` nowhere (`routes/reader.tsx:330-342`). Its A9 question is answered 503 while gone, so it cannot learn of the lock.
- Probe H: `projectsKept` then `projectsLocked` → page 1's canvas and "Words of page 1/2" still drawn, the note editor still holding its text.
- The fix round's point 5 applies "nothing of a locked project stays" to the Library screen (`markGoneLocked`, `forgetDecrypted`), but not to the Reader.
- This already held after the first round, and before task U (with ruling 4) until a range failed, so it is not new. It conflicts with S3b's "copy your text somewhere else now", which needs the text to stay.
- Suggested ruling: on `projectsLocked`, for a project the route last heard was encrypted (it can keep `encrypted` from its last A9 answer), end the reader as "locked" but keep the unsaved note's text in that end view. Or accept it and list it.

### Minor
1. **`NoteDraftKeeper` keeps one slot for all note editors** (`AnnotationList.tsx:466-474`).
   - The page note's editor (`useKeyboardMaking`) and a list entry's editor both report to the same `draftKept`, and the last one to report wins.
   - So an unchanged editor that opens or re-renders, or one that closes (its unmount reports `undefined`), wipes the changed draft of the other. The failure view then shows nothing.
   - This holds only if both can be open at once. I did not stand that up.
   - Fix: keep a Map keyed by editor and show each changed draft (or the last changed one).
2. **"Open again" clears the kept text** (NEEDS A RULING (a)).
   - I accept this, with one reason to reconsider: in the failure view "Open again" comes BEFORE the text, in reading and tab order. A keyboard user reaches it first, and if the new opening fails again the text is gone for good.
   - Cheap mends: put the text above the button, or keep the text until a document actually opens.
3. **A note of spaces only is shown as unsaved, and that is correct.** An EDIT of an existing note shows the edited text, not the saved one (`text !== saved`). A very long note sits in a `rows={4}` read-only textarea that scrolls. Nothing to mend.
4. **`openAgain` moves with EVERY `library.state` that has no `libraryFolder`,** not only an adoption's (`routes/reader.tsx:338`).
   - It is harmless today, because a wait exists only after a refusal while gone, and while gone every state carries `libraryFolder`.
   - But a range that was refused a second time while the library is healthy is asked again on any state frame, and waits silently if none comes.
   - Say so in the comment, or count only the gone → back transition.

### My first look, checked again
- **I1:** mended. The null frame alone asks for nothing; only `library.state` releases the waits.
  - Mutation: release on `source.wait` null as well → 2 tests fail.
  - Probe B2: the null frame alone, then `open:false` → no request (1 → 1), and the only h2 seen is "Library closed".
- **I2 (i):** mended.
  - Probe E2: after the adoption, one range is answered and the other refused again; the reader and the note stay, and the 4 requests stay 4. The next state asks once (5) and the range is handed.
  - Mutation: remove `waited ||` → the two-ranges test fails.
- **I2 (ii):** mended.
  - Probe D2: an older copy → the failure view and "The note you were writing was not saved. Copy it from here if you want to keep it." with "Half" in a read-only, labelled, non-disabled `textarea` (`value`, not `innerHTML`).
  - **A correction to my first look:** I said Probe D showed "This PDF could not be opened." for a file that changed. My probe's answer (101 bytes, `…/8192`) was malformed, and the fix round's fixture shows that the `FileChangedError` sentence is given. The sentence I claimed was wrong.
- **The note never kept for "locked" or "closed":**
  - Mutation: keep the draft for "locked" → "a project locked meanwhile" fails.
  - Probe G: the failure view is already showing the text, then A9 finds the project locked → "Project locked", and the text is nowhere in the page (the screen is unmounted, and the ref is cleared on unmount).
- **Point 4 (the annotation list asks again at the adoption):** mended. Mutation: drop `setListAttempt` → its test fails.
- **Minor 1:** mended (Probe B2).
- **Minor 2:** mended. Mutation: drop `readOnlyReasonId` from `aria-disabled` → its test fails.
- **Minor 4:** mended. I did not re-run the implementer's loop mutation.
- **Minor 6 ("Lock project"):** mended.
  - Double click: removing the guard fails "a double click … sends one request".
  - `projectsLocked`: removing `markGoneLocked` fails both `it.each` rows.
  - An accepted lock reads nothing and shows no error (the guard test).
  - A REFUSED lock, by reading (`Library.tsx:736-741`, `:879-889`): "Locking the project could not be done." or S6 in the service's words; `locking` is reset in `finally`; PROJECT_LOCKED goes to the unlock view.
  - At the adoption the lists are read again as before. The projects marked locked from `projectsLocked` match the service, which locked them.
- **Minor 7:** mended. Removing the gone check makes "LIBRARY_OFFLINE while … NOT said gone" fail in 5.2 s, with no hang.
- **The report's point 4:** done (see Minor 6).
- **S3a:** word for word as in the fix brief's point 6; the quotes are U+201C/U+201D, as in S2; the number comes from `GONE_KEYS_KEPT_MINUTES`. S1, S2, S3b, S4, S5, L1 and L2 are unchanged (their pins pass).

### Runs (single files, `nice -n 10`, at 6b7b782)
- `screens/Reader.test.tsx`: 72
- `routes/reader.test.tsx`: 13
- `reader/AnnotationList.test.tsx`: 39
- `screens/Library.test.tsx`: 61
- `components/SourceWaitNotice.test.tsx`: 78
- `routes/library.test.tsx`: 17
- `screens/Reader.keyboard.test.tsx`: 43

All passed.

### Not checked
- The service's real frame and response timing (SL-I1 rests on reading).
- Whether the list's note editor and the page note's editor can be open at once (Minor 1).
- A screen reader and WebKit's copying from a read-only `textarea`.
