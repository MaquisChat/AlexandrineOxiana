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
