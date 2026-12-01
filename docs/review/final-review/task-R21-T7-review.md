# R21 T7 review (FR-795, the notice and the refusals say it)

Worktree `.claude/worktrees/agent-aec5814627adb9fd4`, branch `r21-t7-gone-notice`, range 8e86b03..ede9324 (one commit). The checks were done by reading the code and by running the tests listed below. `git status --short` is empty at the end; no probe was left.

## Verdict: READY WITH FIXES

One Important finding: a false "offline" sentence is still on the Library screen. The fix is one line, but it is outside T7's file list, so the coordinator decides whether it goes into T7 or onto the clean-up list. There are seven Minor findings.

## Findings

### Important

**I1. `packages/ui/src/screens/Library.tsx:848`: a false sentence is still on the Library screen while the folder is gone.**
- **What happens:** the drop zone's disabled reason (rendered by `DropZone.tsx:149`, wired at `Library.tsx:1202`) is "The library is offline; attaching waits until it is back."
- **Why it is false:**
  - Nothing waits: the drop zone is disabled and a drop is not queued.
  - After a rename, the folder never "is back".
  - It uses "offline", the word the piece drops.
  - It is the same fault for which ruling 6 removes the banner, and it is shown on the screen where S2 sends the person.
- **How I know:** by reading. Plan §1C names this sentence, but no task takes it.
- **Smallest fix:** `const readOnlyReason = "This library is read-only.";`. This leaves `state.readOnlyReason` unused at that line. Alternatively, list it explicitly with FR-795's clean-up.

### Minor

**M1. `packages/ui/src/api/sourceWait.ts:44`: the strict `d.gone === true` check is untested.**
- Mutating it to `d.gone ?` left all 65 tests passing.
- "A key that is not exactly true adds nothing" covers only the three sentence keys, not `gone`.
- **Fix:** add a `gone: "yes"` case to that test. With `lockWaiting: false` it shows L1, not S, which is the honest reading of a malformed frame.

**M2. With `role="status"` (implicitly `aria-atomic="true"`), a frame that adds a key later re-announces the whole of S1+S2+S3/4/5.**
- An identical frame repeated changes no DOM, so it announces nothing. That is right, and the region history in the tests shows it.
- A key arriving in a second frame does get the full long text read again.
- No test covers this. It is acceptable (the status is read whole), but T5 should publish `gone` together with its keys in one frame. This note is for T5's reviewer.

**M3. `packages/ui/src/screens/import/shared.tsx:52`: two sentences say the same thing.**
- Import screens and `KeyField` say "The library's folder cannot be reached (is the drive connected?)." followed by S6 ("…cannot be found…").
- It is not false, only redundant. It is outside T7's files.
- **Fix:** add `LIBRARY_OFFLINE` with a message to the no-lead rule there.

**M4. `apps/browser-extension/src/api.ts:205` and `popup/Popup.tsx:533`: the extension says "No library is open" while the folder is gone.**
- Any 503 `LIBRARY_OFFLINE` is read as "no library open". The popup says "No library is open in the desktop app. Open one, then open this popup again."
- That is false while the library is open and only its folder is gone.
- It is outside the interface package and the plan. List it for FR-795's clean-up.

**M5. Stale documentation and dead code after the banner went.**
- `StatusBanner.tsx:3` still says "offline until the drive returns".
- The `volumeOf` doc at `StatusBanner.tsx:395` and the `libraryPath` doc at `Library.tsx:58` remain, as does the `volume` computation at `Library.tsx:847`, which now feeds nothing.
- This goes with the coordinator's kept "offline" variant and its clean-up.

**M6. No screen-level test that the Library screen shows no "Offline —" banner.**
- Only the `bannersFor` unit test covers it. It is enough today, because `Library.tsx:847` is the only caller.

**M7. The notice does not drop S on `library.state {open: false}`.**
- `setFolder(libraryFolderOf(...))` runs whatever `open` says.
- If T5 or T6 ever sent a closed state that still carried `libraryFolder.gone`, which can happen after a failed reopen or a close while gone, S1 ("opens again by itself") would stand over "Library not found".
- The contract says the closed form carries `libraryFolder` only until the close returns, so this is a point for T5/T6's reviewers and for the join, not a T7 bug.

## Checked and holding

- **The sentences:**
  - S1 to S5 match plan §2 character for character, checked by a script comparing the plan's text with the constants. S2 has the curly quotes U+201C/U+201D.
  - S6 is the same as `LIBRARY_FOLDER_GONE_TEXT`.
  - Sentences are joined by single spaces, each in its own span.
  - Each sentence lives once in source; the test file repeats them only as literals for the word-for-word test.
  - "Switch library" is the exact label at `Library.tsx:926`.
- **Truth and order:**
  - S1 and S2 always show when `gone`. S3, S4 and S5 show only with their keys, in that order; tested, including keys given out of order.
  - The order is L2 over S over L1 over round 20, tested with an injected clock and no real timer.
  - While S shows, N1/N2/N3, the stop button and its failure line are hidden. Round 20's wait is kept in state and comes back with its button when `libraryFolder` is null (tested).
  - A focused "Stop waiting" button that disappears under S hands focus on through the existing `lostFocus` path.
  - `libraryFolder: null` takes S away with no sentence (tested by exact history).
  - Unknown keys are dropped. A non-`true` key adds nothing. `gone: "yes"` shows L1 (see M1).
- **No button, no focus change, nothing named:**
  - Tested on three screens, with `document.activeElement` unchanged.
  - No new CSS and no colour.
  - `lint:css` is clean and `lint:colours` passes.
- **`errorText`:**
  - S6 alone, "No library is open." alone, and the old lead with an empty message, all tested.
  - The changed existing row (`library-error-text.test.ts:99`) is the plan's row and only changes the with-message column.
- **Banner:**
  - `offline` gives `[]`, and the other reasons are asserted unchanged; the new test asserts more than the old one.
  - The changed test was the one asserting the removed behaviour. The `:108` render test of the variant is untouched, so nothing was loosened.
  - Screens still take `readOnly` from `mode`, which is unchanged.
- **Ruling 10 (screens are not torn down):**
  - Nothing in the range touches a screen.
  - Read: `Library.tsx:412-426`. Only `open: false` goes to the chooser; a read-only state only merges.
  - Read: `GovernanceSettings.tsx:548`. The textarea becomes `readOnly` and keeps its value.
  - Read: `reader/AnnotationList.tsx:392`. The note editor is rendered regardless of `readOnly`.
  - Read: `WatchedFolders.tsx:813`. It shows a note only.
  - `SourceWaitNotice` is a sibling, mounted once (`App.tsx:85`), and wraps nothing.
- **Existing `SourceWaitNotice.test.tsx` tests:** the diff removes one line, the import line, which was rewritten. Everything else is added.

## Every place that still says "offline" or reads `LIBRARY_OFFLINE` (interface and clients)

| Place | Shown while the folder is gone |
|---|---|
| `ui/api/library.ts:484` (CODE_LEAD) | Only for a `LIBRARY_OFFLINE` with no message, which the service never sends |
| `ui/screens/Library.tsx:848` | "The library is offline; attaching waits until it is back." (**I1**) |
| `ui/components/StatusBanner.tsx:260-261` | Unreachable variant "Offline — reconnecting… nothing is lost" (kept; clean-up) |
| `ui/screens/FindAcquire.tsx:1514` | The service's sentence, S6 |
| `ui/screens/ZoteroSync.tsx:327` | S6 as the load error; :621 reads again |
| `ui/screens/TranscriptViewer` (through `errorText`) | S6 alone |
| `ui/screens/import/shared.tsx:52` | "…cannot be reached (is the drive connected?)." + S6 (M3) |
| `ui/screens/LibraryChooser.tsx:247`, `LibraryNotFound.tsx:29` | Only when opening or reconnecting, which goes to the not-found flow. Not on an open library |
| `shared/api/sources.ts:144, :159`, `errors.ts:61, :75` | "closed or went offline before…", the service's sentences for a cut act. True enough |
| `apps/browser-extension/src/api.ts:205` → `Popup.tsx:533` | "No library is open in the desktop app…" (M4) |
| `apps/cli/src/session.ts:46` | "the library's folder is not reachable (is the drive or network folder connected?)": the command line's own open. Not false |

## S4 and the button

I agree with the coordinator: S4 can name it.
- **The label:** `runLines` at `shared/api/background.ts:389-392` gives "Resume downloads", or "Resume downloads (N did not complete)", for any run not in a running state with `total − done > 0`. It gives plain "Resume downloads" for one whose list was never read (`total 0`, not finished).
- **A cut run gets it:** a cut run is shown `interrupted` (nothing holds it, `capture/download-run.ts:171`) or `stopped`, and still has items not done. A run that finished with failures also gets it, so the button is not specific to cut runs; that does no harm.
- **Where it renders:** `WorkLines.tsx:636-638`, in an unlocked project's work lines on the Library screen (`Library.tsx:1198-1200`) and on the Capture screen.
- **Caveats on the proposed S4:**
  - The visible label may carry "(N did not complete)". Quoting “Resume downloads” as its start is still recognisable.
  - For an encrypted project the line appears only after unlocking, which S3 already says.
- **Not checked:** I could not check what state T5 actually gives a cut run, because T5 is not built.

I also agree with keeping the unreachable variant until the clean-up.

## Mutations (each restored with `git checkout --`)

| Mutation | Result |
|---|---|
| (a) L1 over S when `lockWaiting` (`folder?.gone && !folder.lockWaiting`) | "S over L1; L2 over S…" fails |
| L2 under S (`silent && !folder?.gone`) | "S over L1; L2 over S…" fails |
| (b) S4 also on `projectsLocked` | Two cases of "…add S3 / S4 / S5, in that order" fail (projectsLocked alone; otherLibrary+projectsLocked) |
| (c) `LIBRARY_OFFLINE` removed from the no-lead rule | The FR-795 errorText test and the changed row fail |
| (d) `bannersFor` pushes the `offline` variant again | "bannersFor: offline gives no banner…" fails |
| `d.gone === true` changed to `d.gone` | **Survived** (M1) |

## Runs (each alone, `nice -n 10`)

- `SourceWaitNotice.test.tsx`: 65 passed, three times in a row.
- `App.test.tsx`: 19.
- `StatusBanner.test.tsx`: 82.
- `library-error-text.test.ts`: 27.
- `FindAcquire.test.tsx`: 236.
- `Library.test.tsx`: 53.
- `TranscriptViewer.test.tsx`: 80.
- `@ao/ui` and `@ao/shared` typecheck: clean.
- `lint:css`: clean. `lint:colours`: ok.

## Not checked

- What a real screen reader announces when keys are added: whether the region is atomic in VoiceOver, and whether the text is repeated.
- The frames T5 and T6 will actually send: keys in one frame or several, and a closed state carrying `gone` (M7).
- The state of a run cut by T5.
- `Library.dismiss` and `Library.recheck` were not run. They are unchanged code paths.
- Anything on a real Mac or a real disk.

## Second look (fix round ede9324..e3edbdc, R776)

**Verdict: READY.** There are no Critical or Important findings, and two Minor ones.

### The eight points, checked

1. **S4.**
   - `SourceWaitNotice.tsx:88` matches the ruled sentence character for character, with U+201C/U+201D (checked by script).
   - The constant lives once; tests use `S4_TEXT` and one word-for-word pin.
2. **The drop zone.**
   - `Library.tsx:848` reads "Nothing can be attached until the library's folder is back." for `offline`, and "This library is read-only." for every other reason (tested for not-writable and locked-by-other-device).
   - **A drop while gone is refused before any request**, at three guards:
     - `DropZone.tsx` `onDrop` returns when `disabled`;
     - the shell's `dropTarget.onPaths` checks `latest.current.disabled`, and so do the picker and the typed paths;
     - `Library.tsx:762` `attach` returns when `readOnly`.
   - No request is sent, so S6 never comes into it.
3. **Only an exact `true` counts.**
   - `gone: "yes" | 1 | "true"` shows L1. The other keys must be exactly `true`, and unknown keys are dropped.
   - Tested by `it.each` "only an exact true counts".
4. **Closed state.**
   - `shownFolder = folder?.gone && closed ? null : folder`. `closed` is set from every `library.state`.
   - The new test runs open+gone, then `open: false` with gone (empty), then a `source.wait` gone while closed (still empty), then `open: false` with L1 (L1), then open and gone again (S). The history is exactly `[S, "", L1, S]`.
   - The existing L1 test "library.state open: false with libraryFolder: L1 stays; without it: cleared" passes unchanged.
   - **The coordinator's sequence, by reading:**
     - open (no `libraryFolder`): empty;
     - gone: S;
     - `open: false`: empty, whether or not the frame carries `libraryFolder`;
     - reopened, with `library.state` open and no `libraryFolder`: empty, with no sentence;
     - reopened but still gone: S.
   - A lost stream after `open: false` keeps `closed`, so S stays away until a `library.state` says open.
5. **Import screens.**
   - `import/shared.tsx:75`: a `LIBRARY_OFFLINE` with a message gives that message alone. An empty or blank message gives the old lead.
   - The other codes take the same path as before; only lines were reordered.
6. **Extension.**
   - The popup renders `{noLibrary}` as a React text child (`Popup.tsx:539`), never as markup.
   - It shows the service's own message unless that is "No library is open." or blank; in those cases, or when the answer is not in the service's shape, it shows its own sentence.
   - The load path and "Use a different port" are both tested.
7. **Dead code.**
   - `BannerContext.volume` (`StatusBanner.tsx:415`) is read by nothing. `ctx.volume` is gone from `bannersFor`, and the only users of `volumeOf` are `LibraryNotFound.tsx:56` and the package's export.
   - `libraryPath`, `known` and the view's `path` are removed, and nothing else refers to them (searched; the e2e `libraryPath` is a local of its own).
   - The only stale item left is the doc comment in M-a below.

### Minor
- **M-a. `apps/browser-extension/src/popup/Popup.tsx:59`: a detached doc comment.** The `/** R745 7: a project the app can read the rules of… */` comment now sits above the new `NO_LIBRARY_TEXT` doc and constant, not above `readableWithoutCapture` (:63), which it describes. **Fix:** move that line down to sit directly above `readableWithoutCapture`.
- **M-b. `Popup.tsx:62`: the service's sentence is copied as a literal.**
  - The extension tells "none open" from "folder gone" by comparing with the literal "No library is open.", which is copied from the service's sentence (svc/state.ts).
  - If the service rewords it, the popup shows the service's words verbatim, which is harmless but a second copy of the string.
  - **Fix (optional):** put the sentence in `@ao/shared` beside `LIBRARY_FOLDER_GONE_TEXT` and compare with that, or let the service send a `reason` for it.

### Mutations (each restored; `git status --short` is empty)

| Mutation | Result |
|---|---|
| Point 2: the old drop-zone sentence (together with the banner pushed again) | "…the drop zone says nothing can be attached until the folder is back" × |
| Point 2: the offline sentence for every reason (`true ?`) | Both `it.each` "the other read-only reasons keep their drop zone sentence" × |
| Point 3: `d.gone === true` changed to `d.gone` | The three `gone` cases of "only an exact true counts" × |
| Point 4: `shownFolder = folder` (no closed guard) | "library.state open: false carrying libraryFolder gone shows no S; L1 still stays…" × |
| Point 4: `shownFolder = closed ? null : folder` (L1 dropped too) | The existing FR-786 test "…open: false with libraryFolder: L1 stays…" × and the new test × |
| Point 5, confirmed alone: `bannersFor` pushes the offline banner again | "…no Offline banner; edits disabled as for any read-only library" × (only that test) |

### Runs (each alone, `nice -n 10`)

**`@ao/ui`:**
- `SourceWaitNotice.test.tsx`: 71, 71, 71.
- `Library.test.tsx`: 57.
- `routes/library.test.tsx`: 15.
- `StatusBanner.test.tsx`: 82.
- `import/shared.test.ts`: 9.
- `ImportWizard.test.tsx`: 57.
- `StepScan`: 3.
- `StepReport`: 25.
- `ReviewQueue.test.tsx`: 130.
- `ProjectReviewQueue`: 26.
- `StepSource.shell`: 7.
- `KeyField.test.tsx`: 6.

**Extension:**
- `api.test.ts`: 30.
- `popup/Popup.test.tsx`: 63.

**Typechecks and lints:**
- Typecheck clean for `@ao/ui`, `@ao/shared` and the extension.
- `lint:css` clean; `lint:colours` ok.

### Not checked
- The import screens' `.firstReads`, `.look` and `.lookUp` files and the extension's other test files: not run, and they are not in the changed paths.
- What T5 will actually send. The UI now drops S on a closed state whatever T5 sends.
- A real screen reader, a real Mac, a real disk.
