# R21 T6 review: the same library back in its place is opened again (FR-795)

Worktree `.claude/worktrees/kg-6`, branch `r21-t6-reopen`, range 9ed42e1..537da7e. Reviewed against plan sections 1, 2, 4 (T6), 5 (point 1), 6 (rulings 1, 5, 7, 9, 10, 11) and the coordinator's two rulings on the report.

## Verdict: READY WITH FIXES

The service side holds under every probe I ran. The fixes are about what the screens make of two answers: the failed reopen, and `GET /libraries` during the quiet close.

## Important

**I1. A failed reopen shows the chooser, not "Library not found", on the screen the person is most likely to be on.**
- Where: `packages/ui/src/routes/library.tsx:198` (`onClosed={chooser}`), `:143`, `:62-71`.
- What happens: the service does what ruling 7 asks. It publishes `{ open: false }` and sets `notFound` (test 6).
  - The Library screen meets `open: false` by calling `onClosed`, which is `chooser()`, which sets `{ kind: "chooser" }`.
  - `notFound` is read only by the route's first look when it mounts (`viewOf`). `LibraryChooser` never reads it.
  - So a person on the Library screen sees "Choose a library", with no "Wait for the drive". S2 sends people to that screen.
  - Only a screen that mounts the route afresh (for example after the Reader ended "closed") reaches "Library not found".
- Why it matters more here: a library that is merely slow to come back can end the automatic wait for good. The probe saw `library.json`, but the open then failed (a disk still settling, or a flap). That leaves the person on the chooser, with nothing waiting for the drive.
  - A torn `library.json` is handled: probe P3 found no verdict, the library stayed gone, and it reopened once the file was whole.
- How I know: by reading the route, `Library.tsx:414-421` and `LibraryChooser.tsx`. `grep notFound` in `packages/ui/src` finds only `routes/library.tsx:64`.
- Smallest fix: in `LibraryFlow`, make `onClosed` look again (`setView({kind:"loading"}); setLooks(n=>n+1)`) instead of going straight to the chooser. `viewOf` then picks "not-found" after a failed reopen and the chooser after a deliberate close, because `forgetOpenLibrary` clears `notFound`. Add a `library.test.tsx` case: state `open:false` with `/libraries` naming `notFound` → "Library not found".
- Where it belongs: this is UI, outside T6's file list. But T6's report says "the existing 'Library not found' screen then shows", and that holds only from a fresh mount.

**I2. `GET /libraries` during the quiet close is acted on by a screen. The coordinator's condition for accepting it is not met.**
- Where: `apps/library-service/src/routes/libraries.ts:126-132` and `packages/ui/src/routes/library.tsx:62-87`.
- What happens: the answer is `{}`, with no `current`, `reopening` or `notFound` (probe P1, and probe P4 for a hung open).
  - The Library route mounting in that window gets `viewOf` → `{ kind: "chooser" }`. Nothing listens there for the later open state.
  - So the person stays on "Choose a library" while the library is open behind it. Choosing it again closes and reopens it.
- How long the window lasts: from the quiet close to `this.session = s` in `adopt`. That covers the engine close, `finishUnfinishedMove`, the lock, `openIndexChecked`, `openRepo` and its roll-back. It is short on this machine, but seconds on a just-mounted external disk.
  - During a hung open (see M2) it lasts for as long as the hang does.
- Smallest fix: the report's option (b). While `goneReopen` is set and there is no session, `libraryView` answers `current` from `goneReopen.state` (`libraryId`, `name`, `mode: "read-only"`, `readOnlyReason: "offline"`). Expose a getter for it, and add one assertion to test 7.

## Minor

1. **`state.ts:2373`: a reopen whose open hangs is "running" for ever, with no probe left.**
   - Probe P4: requests get S6, the state still says gone (S1), and `probe.intervals.size === 0`. FR-786's "not answering" notice therefore cannot show, and nothing ever changes by itself.
   - The way out still works: `POST /libraries/close` returned 200 in 5 ms with `{open:false}`. A quit returned before the held open was released (P5), and the lock was released when the open settled.
   - Fix (or list it): start the probe of `root` before `openLibrary`, or accept it and list it under FR-795.
2. **`state.ts:2327` (T5's Minor 3): `onFolderBack`'s read of `library.json` has no time limit.**
   - If it hangs, `entry.reading` stays true. Every later "there" answer is then dropped, and the reopen never begins while S1 says it will.
   - Nothing else waits behind it: `goneReopen` is not set, and close and quit are unaffected.
   - Fix: race the read against a bound (about 10 s) and treat a timeout as no verdict (`reading = false`).
3. **Mutation M2 shows that the quiet close's silence is not pinned.** Making the quiet close call `publishState()` fails only test 6, which counts states.
   - Tests 1 and 7 pass, because `libraryState()` answers the open snapshot then.
   - So "publishes nothing" is enforced only indirectly. It is harmless now, since the published frame would say `open: true`.
   - Fix: in test 7, assert `states().slice(statesBefore)` is empty while the gate is held.
4. **Mutation M4: the "one reopen at a time" guard (`state.ts:2362`, `this.goneReopen ||`) can be removed with all 9 tests still passing.**
   - It is redundant in practice: the quiet close clears `session` synchronously, so a second call meets `this.session !== s`. `onFolderBack` also allows one read at a time.
   - No test sends two "there" answers during a held reopen. Add one, or say in the doc comment that the session change is the guard.
5. **`library-back.test.ts:625`: `expect(settled).toBe(false)` after `turns(20)` asserts that something "has not happened yet".** It cannot fail for the wrong reason, but it proves little. Better: assert the route has not returned while `g.reached` holds, after awaiting a request that is known to be served.
6. **Not tested:**
   - a second going and coming back after a rolled-back change. Probe P6 shows the warning count stays 1, as in test 2, since it is the kept recovery warning;
   - an older copy of the same id. Probe P2: reopened read-write, and `integrityWarnings` says `truncated` ("the audit log changed outside the app"), so the existing check does say it.

   Both behave correctly. A test for the older copy would pin review focus 1.

## Notes on T5 (not findings against T6)

- **A write at the old place after a rename.** Probe P7: an ordinary `POST /libraries/open` then the folder renamed away at once. `<old place>/Backups` is re-created by the backup check's `fsp.mkdir(dir, {recursive:true})` (`packages/library/src/export/backup.ts:350`, `:588`, `:1258`).
  - The same happened after a reopen followed by a second going (P6, first run). It made the rename back fail with ENOTEMPTY.
  - On a Mac this re-creates a renamed folder under its old name, and Finder's rename back then fails.
  - This is review focus 2, for T5 and the backup code: the `mkdir` should not be recursive above `Backups`, or should check the root.
- **For an encrypted project, a draft in the Reader is lost at the reopen.** Once reads succeed again, A9's question finds the project locked (ruling 4) and ends the reader ("locked"), which unmounts `AnnotationList`.
  - Also: while the folder is gone, a page range the PDF has not fetched yet ends the document (`Reader.tsx` `fail` → state view), which unmounts the note editor for a plain project too.
  - Both predate T6 and follow from ruling 4 and A9. Ruling 10's "after unlocking" cannot hold in the Reader as built.

## What a page can ask or hear during the quiet close (to the adoption)

| What | Answer during the quiet close | Screens that ask or hear it | What each does |
|---|---|---|---|
| `library.state` published | none (quiet). If published, the snapshot `open:true`, read-only, offline (M2) | all | nothing |
| `GET /events`, first frame | snapshot: `open:true`, same id, read-only offline, `libraryFolder` gone (test 7) | Library, Reader, ZoteroSync, WatchedFolders, FindAcquire, Capture, StepRun, governance | stay where they are, read-only |
| `source.wait` frame | none, except one if `otherLibrary` had been said (that key is dropped) | SourceWaitNotice | S1/S2 stay |
| `GET /libraries` | `{}`: no current, reopening or notFound (P1) | Library route first look; LibraryChooser; Reader load; WatchedFolders; governance `libraryMode` | **Library route → chooser (I2)**; Reader: its source read fails with S6 anyway; WatchedFolders: ignores it; governance: mode unknown, harmless |
| Any `requireSession` route | 503 `{LIBRARY_OFFLINE, S6, offline}` (test 7, P4) | all reads and saves | `errorText` says S6. ZoteroSync sets `noLibrary` and recovers on the next state, because the mode changes |
| `library.state` at the adoption | `open:true`, same id, read-write, no `libraryFolder` | Library: state merged, no remount (`key` = same id). Reader: `ask()` → `GET /projects` (plain: nothing; encrypted: ended "locked") | plain-project drafts kept |
| A failed reopen | `{libraryFolder:null}`, `{open:false}`, `notFound` | Library screen → `onClosed` → chooser (**I1**). Reader → "closed" | — |

Ruling 10, traced by reading (plain project):
- **Reader note editor** (`AnnotationList` → `NoteEditor`): its text is local state. `readOnly` turns on and off without unmounting it. While read-only, `saveNote` returns doing nothing. After the adoption, `readOnly` is false and the note can be saved.
- **SourceDetail**'s edit form: the draft is kept unless the source changes, and Save is enabled again with `readOnly=false`.
- **Encrypted projects:** not kept (see the notes on T5).
- **After the adoption:** same id and no `libraryFolder` (test 1, stream).

## Mutations (each restored; `git status --short` empty at the end)

| Mutation | Result |
|---|---|
| M1: the id check off (`onFolderBack`: `other = false && …`) | test 5 fails |
| M2: the quiet close publishes state | only test 6 fails (Minor 3) |
| M3: `reopen.superseded = true` removed | test 8 fails |
| M4: the `this.goneReopen ||` guard removed | all pass (Minor 4) |
| M5: `libraryState`'s snapshot branch off | test 7 fails |
| The rolled-back change "said once" | not mutable in T6's code; that is `openRepo`'s. Test 2 and probe P6 show one warning after each reopen |

## Runs (each file alone, `nice -n 10`)

- `library-back` ×3: 9/9 each time.
- `library-gone`: 14/14.
- `library-folder`: 15/15.
- `open-library`: 26/26.
- `close-during-attach`: 14/14.
- `move-finish`: 48/48.
- `server`: 166 passed, 1 skipped.
- `typecheck`: clean.

The changed T5 test (`library-gone.test.ts:457`) is right: its first half now asserts the reopen, and the rest is unchanged apart from the frame indexes. T6 adds one log line, carrying `describe(err)` only. Test 6 checks the log for path and names.

The probe file `apps/library-service/src/zz-probe-t6-review.test.ts` (P1–P7) is removed.

## Not checked

- A real disk replugged or a share remounted on a Mac (timing of `library.json` against the rest of the folder; a Mac waking from sleep).
- A real hung read on a network share (M1, M2).
- Whether the Finder rename back fails as in the T5 note.
- UI behaviour, which I checked by reading only: no UI test was run or written.
- "Resume downloads" after the reopen: by reading `downloads.ts:1-20`, a run the journal says is running but nothing holds is shown interrupted with Resume. Not run.
