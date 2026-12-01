# R21 T7 report: the notice and the refusals say it (FR-795)

Worktree `.claude/worktrees/agent-aec5814627adb9fd4`, branch `r21-t7-gone-notice`, base 8e86b03, head **ede9324** (one commit). Not pushed.

## What was built
- **Shared type** `LibraryFolderView` gains `gone?: true; otherLibrary?: true; projectsLocked?: true; downloadsStopped?: true` (`packages/shared/src/api/sources.ts:239-245`, with a doc paragraph).
- **S6 in shared:** `LIBRARY_FOLDER_GONE_TEXT` (`packages/shared/src/api/sources.ts:251`), beside the type, for T5's 503.
- **`libraryFolderOf`** (`packages/ui/src/api/sourceWait.ts:38`): keeps each new key only when it is exactly `true`. `lockWaiting` must still be a boolean, as before.
- **`SourceWaitNotice.tsx`:**
  - Exported `S1_TEXT` … `S5_TEXT` (:79-90) and `S6_TEXT = LIBRARY_FOLDER_GONE_TEXT` (:91).
  - Rendering (:306): `silent ? L2 : folder?.gone ? S : folder ? L1 : round 20`. S is S1, " ", S2, then " " S3 / S4 / S5 for `projectsLocked` / `downloadsStopped` / `otherLibrary`, in that order, each in its own `<span>`. There is no button and no `UserText`, because nothing of the person's own is shown.
  - Round 20's wait is kept underneath and comes back with its button, as under L1.
  - Nothing else in the component changed. The stream, the L2 rule, the focus rule and the frames are all as before.
- **`errorText`** (`packages/ui/src/api/library.ts:530`): `LIBRARY_OFFLINE` with a message joins `RATE_LIMITED` / `LIBRARY_CLOSED`, so it is said in the service's words alone. With no message it still gets the old lead.
- **`bannersFor`** (`packages/ui/src/components/StatusBanner.tsx:424`): `offline` gives no banner. The `offline` variant and its rendering stay in `StatusBanner` (see below).

## Tests (each seen failing before the code, for the right reason)
`SourceWaitNotice.test.tsx`, a new describe "the library's folder gone (FR-795, S1 to S5)" (:876):
- "the sentences, word for word (R759 ruling 6)": S1–S6, with S2's curly quotes as `“…”`, and `LIBRARY_FOLDER_GONE_TEXT === S6_TEXT`.
- "gone: S1 and S2 on any screen, no button, focus unchanged": `it.each` over 3 screens, with a `library.state` read-only/offline. Also asserts no `dir="auto"` element, so nothing is named.
- "projectsLocked / downloadsStopped / otherLibrary add S3 / S4 / S5, in that order": `it.each`, 5 cases (each alone, all three, two given out of order). The spans are asserted in order, and a frame without the keys takes their sentences away.
- "a key that is not exactly true adds nothing".
- "S over L1; L2 over S; while S shows, round 20's N1 and its button are not shown". It runs on `scriptedEvents()` with the injected clock and no real timer:
  1. L1 with the lock sentence.
  2. Gone: S plus S3 (no L1, no lock sentence, no button).
  3. One no-answer: S stays.
  4. A second no-answer past the minute: L2.
  5. Reopened, still gone: S.
  6. L1.
  7. Null: N1 and its button are back.
- "a frame with libraryFolder null takes S away with no sentence": the history is exactly `[S…, "", S, ""]`, via `library.state` without the key and via `source.wait { libraryFolder: null }`.

The other test files:
- `library-error-text.test.ts:113` "errorText: LIBRARY_OFFLINE with S6 says S6 alone; with 'No library is open.' says that alone; with no message, the lead (FR-795)": failed first.
- `StatusBanner.test.tsx:439` "bannersFor: offline gives no banner; the other reasons are unchanged": failed first (it got `[{kind:"offline"}]`).
- `App.test.tsx:297` "S1 shows on the About screen": shows `S1 S2` above "Back to library", with no button and focus kept. It was not run before the code. Afterwards it was checked to fail with S switched off (`false && folder?.gone`): ×.

Mutation checks (each restored):
- S hidden when `lockWaiting`, so L1 wins: "S over L1…" fails.
- S switched off: the App test fails, and so do all the S tests (seen at the first red run).

## Researcher-visible sentences, new or changed
- S1: "The folder your library is kept in cannot be found. If it is on an external disk, check that the disk is plugged in and switched on; if it is on a network drive, check that you are connected to it. Until the folder is back, nothing can be saved, and screens cannot load anything from the library. The app opens the library again by itself when the folder is back in its place."
- S2: "If you renamed or moved the folder, or the disk now has a different name, use “Switch library” on the Library screen and open the library from where it is now."
- S3: "The projects you had unlocked were locked when the folder went; you will need their passphrases again."
- S4: "Downloads that were running stopped when the folder went; start them again once the library is open."
- S5: "A different library is now in that place, so the app has not opened it. It goes on waiting for this library's folder."
- S6 (the service's message, said alone): "The library's folder cannot be found, so this could not be done. The library opens again by itself when its folder is back."
- Changed: a `LIBRARY_OFFLINE` with a message no longer has "The library is offline, so nothing was changed. It reconnects when its drive returns." before it. This also mends "No library is open.".
- No longer shown: the Library screen's "Offline — reconnecting when … returns. Nothing can be changed until then; nothing is lost."

## Existing tests changed
- `library-error-text.test.ts:99`, the `LIBRARY_OFFLINE` row of "%s, answered with and without a message": with a message it is now "No." alone. The no-message column is unchanged. This is the row the plan names.
- `StatusBanner.test.tsx`, "offline libraries name the volume" (was :437): it asserted the banner that T7 removes. It is replaced by "bannersFor: offline gives no banner; the other reasons are unchanged". The plan names `StatusBanner.test.tsx:108` instead; see the first line under "Not as the plan expected".
- Every existing test of `SourceWaitNotice.test.tsx` and `App.test.tsx` is untouched. Only the import lists changed and tests were appended (checked with `git diff -U0`: no removed line except the two import lines).

## NEEDS A RULING
- **S4 and the button's words (ruling 6's added check).**
  - What I found:
    - After a reopen, a cut run is shown `interrupted`, with the button "Resume downloads" (or "Resume downloads (N did not complete)").
    - `packages/shared/src/api/background.ts:391-392` makes the label, and `packages/ui/src/components/WorkLines.tsx:636-638` renders it.
    - That button is shown in the project's work lines on the Library screen (`screens/Library.tsx:1200`) and on the Capture screen (`screens/Capture.tsx:1396`).
    - The sentences in `background.ts` already say "press Resume downloads" (:362, :366).
  - Proposed S4: "Downloads that were running stopped when the folder went; once the library is open, press “Resume downloads” to start them again."
  - S4 is built as written.

## Not as the plan expected (one line each)
- **StatusBanner test:** the plan names `StatusBanner.test.tsx:108`, which is the render test of the `offline` variant. I left that test and the variant itself in place, unreachable from `bannersFor`. The test that had to change is the `bannersFor` one (was :437). If the coordinator wants the variant and its false sentence removed, that also changes :106-108, and makes `volume` and `volumeOf`'s use at `Library.tsx:847` dead.
- **Library.tsx:848** still says "The library is offline; attaching waits until it is back." when an attach is refused while offline. It is not in T7's files. Its words are close to the old banner's.
- **The import screens' own `errorText`** (`screens/import/shared.tsx:52, :71-77`) still leads `LIBRARY_OFFLINE` with "The library's folder cannot be reached (is the drive connected?).", then S6. Two sentences saying the same thing, not false. It is not in T7's files.
- **Where S6 lives in shared:** I put `LIBRARY_FOLDER_GONE_TEXT` in `api/sources.ts`, the file the plan names, rather than in `api/errors.ts` beside `LIBRARY_CLOSED_TEXT`.
- **Gone together with `lockWaiting: true`:** this shows S alone. The lock sentence is not shown, since S over L1 and S3 says the locks.
- **`otherLibrary` without `gone`:** this shows nothing of S5 (L1 if the frame is otherwise L1). T5 sends it only with `gone`.
- I ran `git stash list` once, by slip, while checking formatting. It only lists and changed nothing; no stash was made.
- Prettier is not the project's formatter: there is no config, and the base file fails its default check too. So it was not applied.

## Runs (each alone, `nice -n 10`)
- `SourceWaitNotice.test.tsx`: 65 passed, twice.
- `App.test.tsx`: 19
- `library-error-text.test.ts`: 27
- `StatusBanner.test.tsx`: 82, twice.
- `FindAcquire.test.tsx`: 236
- `TranscriptViewer.test.tsx`: 80
- `ZoteroSync.test.tsx`: 62
- `Library.zotero.test.tsx`: 15
- `shared.test.ts` (`@ao/shared`): 15
- `@ao/shared` and `@ao/ui` typecheck: clean.
- `lint:css` clean; `lint:colours` "ok: no hard-coded colours in src/**/*.ts(x)".
- Scratch copy `SWN.orig.tsx` (in my own scratchpad) removed by exact name.
- `git status --short`: empty.

## Fix round (R776)

Head **e3edbdc**: eight commits on ede9324, one per point. Not pushed.

### 1. S4 names the button (32e2891)
- **Code:** `SourceWaitNotice.tsx:88`.
- **New sentence, word for word:** "Downloads that were running stopped when the folder went; once the library is open, press “Resume downloads” to start them again."
- **Test:** the pin in "the sentences, word for word (R759 ruling 6)" changed. I saw it fail before the constant was changed. No other test pinned S4; they use `S4_TEXT`.

### 2. The drop zone while the folder is gone (70eefb8)
- **Code:** `Library.tsx:848`. For the reason `offline` the drop zone now says, word for word: "Nothing can be attached until the library's folder is back."
- **It replaces:** "The library is offline; attaching waits until it is back."
- **Tests** (`Library.test.tsx`):
  - "while the library's folder is gone (offline) the drop zone says nothing can be attached until the folder is back" (:350): failed first; it received the old sentence.
  - `it.each` "the other read-only reasons keep their drop zone sentence" (:379), for not-writable and locked-by-other-device: "This library is read-only." This one passed before and after, as it should.

### 3. Only an exact `true` counts (2a82d43)
- **Test:** `SourceWaitNotice.test.tsx:942`, `it.each` "only an exact true counts". It covers `gone: "yes"`, `gone: 1`, `gone: "true"` with `projectsLocked: true` (each shows L1, not S), `projectsLocked: 1` / `downloadsStopped: "true"` / `otherLibrary: "yes"` (S1+S2 only), and unknown keys (S1+S2 only).
- **Seen failing:** with `d.gone === true` loosened to `d.gone`, the three `gone` cases failed. The code was restored and they pass.
- **One slip, mended in a36ba26:** this commit's table used functions, and the typecheck refused them (TS7024). It now uses plain values.

### 4. S is dropped on `open: false` (a36ba26)
- **Code:** `SourceWaitNotice.tsx`:
  - a `closed` state (:159), set from every `library.state` (:218);
  - `shownFolder = folder?.gone && closed ? null : folder` (:306), used for S and L1 alike, so a gone folder while closed shows nothing;
  - L1 (no `gone`) still stays through `open: false`. The existing test "library.state open: false with libraryFolder: L1 stays" passes unchanged.
- **Test:** "library.state open: false carrying libraryFolder gone shows no S; L1 still stays through open: false" (:1003). It failed first.
- **The sequence it runs:**
  1. S.
  2. `open: false` with `GONE`: the region is empty.
  3. A `source.wait` frame saying gone while closed: still empty.
  4. `open: false` with `{ lockWaiting: false }`: L1.
  5. Open and gone again: S.
- The history is asserted exactly: `[S, "", L1, S]`.

### 5. No "Offline —" banner on the Library screen, and edits off (11ff8e9)
- **Test:** `Library.test.tsx:363`, "while the library's folder is gone (offline): no Offline banner; edits disabled as for any read-only library". It checks:
  - the drop zone has `aria-disabled`;
  - Attach files…, New collection, New tag, Rename tag and New project are disabled;
  - "Offline —" and "reconnecting when" are nowhere on the screen;
  - no status region mentions offline or Read-only.
- **No product change:** the behaviour was already there from ede9324, so the test passed on arrival. I showed it can fail with two mutations, each restored:
  - the `bannersFor` offline banner pushed again: ×;
  - the drop zone not disabled when read-only: ×.

### 6. Stale comments and dead code (64a0159)
- **Removed, since nothing read them any more:**
  - the `volume: volumeOf(libraryPath)` computation and the `volumeOf` import (`Library.tsx:847`, :28);
  - the Library screen's `libraryPath` prop and its doc;
  - in `routes/library.tsx`, the `libraryPath` pass, the view's `path`, and the `known` libraries list, which fed only that path.
- **Comments updated:**
  - the `StatusBanner.tsx` header no longer says "offline until the drive returns";
  - the `volumeOf` doc now names its real users: "Library not found", and the kept variant.
- **Kept:**
  - the `offline` variant and its render test, as ruled;
  - `volumeOf`, which `LibraryNotFound.tsx:56` uses;
  - `BannerContext.volume`, now documented as read by nothing. Removing the field would make an existing `StatusBanner.test.tsx` test, the one that passes `volume` in its context, fail the typecheck, so I left it.
- **Runs:** `routes/library.test.tsx` 15 and `Library.test.tsx` 57 pass.

### 7. The import screens (d85bbf9)
- **Code:** `screens/import/shared.tsx:75`. A `LIBRARY_OFFLINE` with a message is said in it alone. With no message (or a blank one) it keeps "The library's folder cannot be reached (is the drive connected?)."
- **Test:** `screens/import/shared.test.ts:19`, covering S6 alone, "No library is open." alone, and the lead with no message and with a blank message. It failed first; it received the lead plus S6.
- **Also run:** `ImportWizard.test.tsx` 57. Nothing was left of this point.

### 8. The browser extension (e3edbdc)
- **Code:**
  - `api.ts:188-224`: `changePort` returns `offline` (the app's own sentence) with `projects: null` for a 503 LIBRARY_OFFLINE.
  - `Popup.tsx:60-62`: `NO_LIBRARY_TEXT` and `offlineText`.
  - `Popup.tsx:176, :368`: `noLibrary` is now the sentence to show.
  - `Popup.tsx:537`: renders that sentence.
  - For "No library is open." (or none) the popup keeps its own "No library is open in the desktop app. Open one, then open this popup again." Any other message, such as S6, is shown in the app's words, as plain React text.
- **Tests, each failed first:**
  - `api.test.ts:224`: `changePort` hands on S6, and "No library is open.", as `offline`.
  - `Popup.test.tsx:159`: at load while gone, S6 once, no "no library is open", and no "No project allows browser capture".
  - `Popup.test.tsx:252`: the same after "Use a different port".
- The existing popup and api tests pass unchanged (63, 30). The extension typecheck is clean. Nothing was left of this point.

### Sentences new or changed in this round
- S4: as in point 1.
- The drop zone, reason `offline`: "Nothing can be attached until the library's folder is back."
- Import screens: a LIBRARY_OFFLINE with a message is now that message alone (S6, or "No library is open.").
- Extension popup: a LIBRARY_OFFLINE other than "No library is open." shows the app's own sentence (S6) in place of "No library is open in the desktop app. Open one, then open this popup again."

### Runs (each alone, `nice -n 10`)
- `SourceWaitNotice.test.tsx`: 71, 71, 71 passed.
- `App.test.tsx`: 19.
- `StatusBanner.test.tsx`: 82.
- `library-error-text.test.ts`: 27.
- `Library.test.tsx`: 57.
- `routes/library.test.tsx`: 15.
- `import/shared.test.ts`: 9.
- `ImportWizard.test.tsx`: 57.
- Extension: `api.test.ts` 30, `popup/Popup.test.tsx` 63.
- Typecheck clean for `@ao/ui`, `@ao/shared` and the extension.
- `lint:css` clean; `lint:colours` ok.
- My scratch file `t7-p5-test.txt` (in my own scratchpad) was removed by exact name.
- `git status --short`: empty.
