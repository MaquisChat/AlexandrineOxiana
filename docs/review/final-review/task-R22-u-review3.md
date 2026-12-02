# Round 22, task U — third look (6b7b782..ece2730, the second and third fix rounds)

Worktree `kg-2`, branch `r22-u-gone-screens`, at ece2730. Every probe was removed, every mutated file restored; `git status --short` is empty at the end. No command was refused. (The container restarted once during the look; the work was resumed from a clean tree.)

## Verdict: READY WITH FIXES

## Important

**I1. The Reader's "locked" end keeps the source's decrypted title on the page.**
- Where: `packages/ui/src/routes/reader.tsx:426-431`. The `ended` view renders `<h1>{title ? <UserText>{title}</UserText> : "Reader"}</h1>` above "Project locked". `loaded` (with `title` and `files`) stays in the route's state.
- What happens: `projectsLocked` ends an encrypted project's reader as locked (as ruled). The source's title, which the service gives only with the key, stays as the page heading for as long as the person stays there. Ruling 28 says nothing a locked project decrypted stays on a screen.
- How I know: a probe line in the test "an encrypted project: projectsLocked in %s ends the reader as locked…" (`screens/Reader.test.tsx:2354`): `expect(anywhere()).not.toContain("Ethnography at Work")`. It fails on both rows, through `library.state` and through `source.wait`. The page text was "Ethnography at Work" followed by "Project locked…".
- The same heading follows an ordinary lock (A9 or a 423), so this is older than task U. But the second fix round made this the end view for `projectsLocked`, and its test checks the pages, the page text and the note, but not the title.
- Smallest fix: when `ended === "locked"`, show "Reader" as the heading and drop the title (also drop `loaded`'s `title` and `files` at the end). Add the title to the test's `anywhere()` check.

**I2. Find and acquire keeps the encrypted project's collection names after `projectsLocked`.**
- Where: `screens/FindAcquire.tsx:623-625` sends `lockedWhileGone` to the queue only. The queue's `markLocked` (`:1506-1517`) clears the queue. The screen's `collections` state (`:366`) and its Collection `<select>` (`:981-987`) are not touched.
- The engine needs the key for a project's collections (`packages/library/src/repo/repo.ts:528`), and the Library screen forgets them at a lock (`Library.tsx:339`, `forgetDecrypted`).
- How I know: a probe line in "FR-795: projectsLocked in %s shows an encrypted project as locked and its queue goes" (`screens/FindAcquire.test.tsx:1428`): no `<option>` with the text "Chapter 1" after the frame. It fails on both rows: the options still include "Chapter 1".
- Smallest fix: on the frame, when the chosen project is not known plain, also `setCollections(undefined)` and `setCollectionId("")`, as the screen's own reset does at `:588-589`. Assert it in that test.

## Minor

1. **Kinds from another library can survive into a new one** (`api/projectKinds.ts:24, :36-41`).
   - A list answer always keeps the record's `libraryId` (`{ ...records.get(noted), kinds }`). `noteLibraryState` treats a record with no `libraryId` as "the same library".
   - Probe (a unit test, removed), case 1: a list of library A, all plain, is answered before any state. Then a state of library B arrives. Result: `mayBeEncrypted(c, "X-of-B")` is false.
   - Case 2: A's list is sent, then the app's own `POST /libraries/open` succeeds and B's state comes, and only then A's answer arrives. Result: `mayBeEncrypted(c, undefined)` is false.
   - In both cases a gated screen of B is let through. Both last only until B's next list answer, and B's Library screen reads one at once. So it is narrow.
   - Fix: keep the kinds only when `r.libraryId === state.libraryId`. Drop list answers to requests sent before the last library change (a generation number taken at send time).
2. **The route's rule "only `library.state` clears `folderGone`" is pinned by no test.**
   - I restored the old clearing on a `source.wait` null frame (`routes/reader.tsx:347`): all 80 tests of `Reader.test.tsx` pass, probe I included. That test is held by `askOpen`'s `sentGone` instead.
   - The rule matters for a part SENT between the null frame and the adoption's state: with the old clearing, it is refused and ends the document.
   - Fix: add that case to the test.
3. **The FindAcquire plain-project guard rests on a real 50 ms timer and on "has not happened"** (`FindAcquire.test.tsx:1444-1448`).
4. **The gate's Capture case shows no project content.**
   - Its `ready` text is the field label "Links, one per line", and the queue is empty (`App.lockGate.test.tsx` CASES, Capture).
   - So "nothing of it is left" proves only the typed link and the label for Capture.
   - Fix: serve one queue entry with a recognisable title.
5. **The gate's locked view has no `h1`** (`App.tsx:111-115`).
   - It is a `<main aria-label="Project locked">` holding the Reader's section, with an `h2`.
   - The Reader's own ended view has an `h1` above the same `h2`. Heading levels skip on the gated page.
6. **Several kept drafts in the failure view share one accessible name** (`Reader.tsx:1013-1015`).
   - Each `textarea` is `aria-labelledby` the same sentence, and the keys are array indexes.
   - Rare: two editors cannot both be open (R240 d).
7. **Watched folders' `markLocked` leaves `collections` in state** (`WatchedFolders.tsx:183, :305-313`).
   - It is not shown: the locked view returns early at `:798`, and the dialog is closed. But it stays in the page's memory while the screen is mounted.
   - Fix: add `setCollections([])` to `markLocked`.

## Every screen after `projectsLocked` (encrypted project)

| Screen | Left after the frame | How I know |
|---|---|---|
| Library screen and source detail | nothing decrypted (`forgetDecrypted`; detail unmounted) | the earlier review's mutation; reading `Library.tsx:355-368` |
| Reader | **the source's title as the heading** (I1); pages, text, notes and drafts gone; handle destroyed; no request at the adoption | probe; tests |
| Fieldwork | participants without details, sessions, consents: what a locked project's read gives anyway (`repo/fieldwork.ts:159-171`) | reading; the route mutation fails both FR-795 tests |
| Governance form | rules shown as for a locked project (`projectLocked`) | reading only |
| Watched folders | locked view; `collections` still in state, not shown (Minor 7) | mutation; reading |
| Find and acquire | **collection names in the select** (I2); queue gone | probe |
| Transcript viewer, Review queue, Import wizard, Audit log, Capture | unmounted by the gate; locked view; focus on its heading | `App.lockGate` tests and mutations |
| Missing files, Move library, Zotero, Search sources, Your library, Tools, Appearance, About, Extension | nothing from a project's key (file paths, settings, Zotero's own data) | reading |

Module-level memory: `lostCreates` holds names typed for creation; `FindAcquire.startPresses` holds ids; `TranscriptViewer.languageNames` holds language codes; `projectKinds` holds ids and flags. None holds decrypted content. The notice's store holds the project's name, which is not encrypted.

## Checked and holding
- S3a and S3b match ruling 28 character for character (scripted compare, curly quotes included). The number comes from `GONE_KEYS_KEPT_MINUTES` (10). The live region's change from S3a to S3b is heard once (`SourceWaitNotice.test.tsx:979-1000`).
- The gate:
  - It closes only while `shownFolder.projectsLocked`, and only on the five paths.
  - The two picker paths never take the address's project.
  - A plain project's typed text stays.
  - `Shell` is not keyed, so its state holds through back, forward and in-app navigation. A gated address of an encrypted project reached while locked is never mounted, and no request is sent (tested).
  - The record is filled only in the wrapper around answers the app already gets.
- The note in the failure view comes before "Open again" in reading and tab order. It is kept through a failed "Open again", and dropped at "locked" and at unmount.
- The late refusal: re-asked once after an adoption, otherwise it waits; no spin. Only a change from gone to back releases a wait. I found no path where a wait stays unreleased while the library is open and healthy, unless the folder goes again (a new adoption then releases it) or the library closes (the reader ends "closed").

## Mutations (each restored)
| Commit | Mutation | Result |
|---|---|---|
| 6f807f7 | `lockedWhileGone` always false (`routes/reader.tsx`) | 3 of the 4 projectsLocked tests fail (the plain guard passes, as it should) |
| dcfe0ff | no re-ask after an adoption (`Reader.tsx` `askOpen`) | 2 of the 3 "arrives late" tests fail |
| dcfe0ff | `source.wait` null clears `folderGone` again | **all 80 pass** (Minor 2) |
| b2cebb1 | `fail` drops the shown text when no new draft came | "the text is kept until a document has actually opened again" fails |
| 3c3e97b | governance route does not mark projects locked | both FR-795 tests fail |
| 3c3e97b | WatchedFolders never takes the frame | both FR-795 tests fail |
| d455950 | unknown kinds count as plain (`mayBeEncrypted`) | 5 "never learned" tests fail |
| ece2730 | picker paths take the address's project | 2 picker tests fail |
| b0ff507 | not mutated: the strings are pinned verbatim, and the scripted compare matches | — |

## Runs (single files, `nice -n 10`, at ece2730 unless mutated)
`Reader.test.tsx` (filtered, and in full under one mutation: 80), `App.lockGate.test.tsx` (34), `WatchedFolders.test.tsx` (filtered), `governance.test.tsx` (filtered), `FindAcquire.test.tsx` (filtered), and a probe unit test of `projectKinds`.

## Not checked
- The real service's order of frames and answers.
- The Governance form's content after the frame, beyond reading.
- WebKit and a screen reader for the gate's view and the failure view's textareas.
- I ran no unmutated full-file runs other than those listed. I did not rerun the typecheck.

## Look at the fourth fix round (ece2730..01e1422)

Every probe was removed and every mutated file restored. `git status --short` is empty at 01e1422. No command was refused. One loop of test runs was moved to the background by the tool's own time limit; I waited for it to finish and started nothing meanwhile.

### Verdict: READY WITH FIXES (one test to make certain; the product code holds)

### Important
**F4-I1. The main `projectsLocked` test of the Reader is uncertain.**
- The test: `screens/Reader.test.tsx`, "an encrypted project: projectsLocked in the folder's own frame ends the reader as locked…", in `describe("projectsLocked while the folder is gone")`.
- What happens: I ran the file four times, unmutated, at 01e1422. One run failed on this row; the other three passed 84/84. The implementer's report records the same failure, "Controller is already closed".
- The cause: after the reader has ended, the test sends `library.state` (OPEN_STATE) on the stream that `end()` aborted. `eventStream().send` (`:672-676`) calls `enqueue` on a controller that may already be closed, depending on whether the cancel has arrived yet.
- This dates from the second fix round (6f807f7). I missed it in my third look.
- The smallest fix: make `send` in `eventStream` ignore a closed controller (try/catch). The test's check "nothing is asked at the adoption" stays meaningful: the reader has stopped listening, and `lateAsked` is still counted.

### Minor
1. "a project whose kind the reader never learned … counts as encrypted" does not check the title.
   - Under the mutation "never drop the title", it still passes.
   - The other five title tests catch that mutation, so this is a gap in one test only.

### Each point, by probe or mutation
| Point | Check | Result |
|---|---|---|
| I1: title at `projectsLocked` (both frames) | my probe line is now in the test; mutation "never drop what was loaded" (`routes/reader.tsx:275`) | both rows fail. So do "own question", "library closed" and "423 while reading" (5 in all) |
| The screen's own 423 tells the route | mutation: `fail` does not call `onLocked` | "a part of the file answered 423 while reading" fails |
| 423 on the annotations' list | probe: list answered 423 | "Project locked", h1 "Reader", title nowhere: holds |
| 423 on a note's save | probe: typed note, PATCH answered 423 | "Project locked", h1 "Reader"; the title and the typed text are in no text and no field value: holds |
| I2: Find and acquire's collections | mutation: the clearing skipped | both rows fail on "Chapter 1" |
| Minor 1: the record belongs to one library | mutation: no generation check, and kinds kept at the first state | both of my cases (now in `projectKinds.test.ts`) fail |
| Minor 2 | the route-level rule is now pinned (the implementer's mutation, as reported) | not re-run by me |
| Minor 3 | the plain guard now waits on a handled event and holds the reads; no timer left | read |
| Minor 4 | Capture's case serves a capture with the address "https://video.example.org/harbour-master-letters" | read |
| Minor 5 | an `h1` with the screen's fixed name; `main` labelled by it | read: the gated screens' own h1s carry the title (e.g. "Transcript: …"); the gate's carries only the fixed word |
| Minor 7: Watched folders | mutation: `setCollections([])` removed | "projectsLocked forgets the project's collections as well" fails |

### The "closed" end
- The title and the files go unless the route's own question last said the project is plain (`routes/reader.tsx:274-275`). This is right: a close wipes every key.
- A plain project's title was never encrypted.
- A project whose kind was never learned counts as not plain, the safe side.
- Left at "closed": `availability` (a status), `readOnly`, `libraryId`. Nothing decrypted.
- At "gone" (the project deleted) the title stays. A deleted project's key is no longer used, and the ruling named locks only.
- No screen sets `document.title`.

### The table of screens again (encrypted project, after `projectsLocked`, at 01e1422)
| Screen | What is left |
|---|---|
| Library screen and source detail | nothing decrypted (unchanged) |
| Reader | h1 "Reader"; no title, page, text, note or draft. `loaded` keeps no title and no files |
| Fieldwork | what a locked project's read gives anyway (unchanged) |
| Governance form | locked form (unchanged; read only) |
| Watched folders | locked view; collections emptied |
| Find and acquire | queue locked; collections and the chosen collection forgotten |
| Five gated screens | unmounted; the gate's view with a fixed h1 |
| Others | nothing from a project's key |

Nothing a locked project decrypted is left that I could find.

### Runs at 01e1422 (single files, `nice -n 10`, foreground, unmutated)
- `screens/Reader.test`: 84 passed in 3 of 4 runs; 1 failed once (F4-I1).
- `routes/reader.test`: 13. `routes/reader.find`: 22. `routes/reader.firstReads`: 7.
- `Reader.find`: 25. `Reader.firstReads`: 4. `Reader.highlights`: 31. `Reader.keyboard`: 43. `ReaderHandover`: 3. `AnnotationList`: 40.
- `FindAcquire`: 244. `App.lockGate`: 35. `api/projectKinds`: 11. `App.test`: 19. `WatchedFolders`: 69. `Capture`: 114.
- `@ao/ui` typecheck: clean.

### Not checked
The real service's timing; WebKit; a screen reader.
