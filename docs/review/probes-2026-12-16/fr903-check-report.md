# fr903-check — FR-903: what "Capture links" sends after the library changes

16 December 2026 UTC. Checkout `the probe checkout`, branch `wip/fr903-failing-check`, on base `e8beedbf`. Tests only: no product code, no existing test and no configuration was changed. Nothing was pushed. No command was refused.

## In short

- **All three probes fail on today's code**, each for the reason the list entry gives. The three lost checks are written again as three tests in one new file.
- **A normal switch of library in the running app does unmount the Capture screen** (from reading the code, section 5). I found no way in the shipped desktop app for a *different* library to be opened while the screen stays mounted. The fault is real inside the screen; today's app does not seem to offer a person a path to it.
- The third case has a cousin that needs no library change at all and, as far as the screen goes, can be reached in the app today (a hidden legal basis is sent with a link; section 8, V3).
- Everything here ran against the mocked service. The real service, the desktop app, a real download and what is saved were not run.

## 1. What the list entry claims

FR-903 (review list lines 1113–1117, ruling R1071), "A social capture draft can survive replacement of the library", open since 14 December 2026:

- In a synthetic probe with the mocked service, unsent social links and legal-basis details stayed in the Capture screen when a replacement library had a project with the same ID.
- Follow-up: with the screen still mounted and the project ID matching, the earlier link and legal basis were posted only after an explicit press of "Capture links"; this happened on direct replacement and when the library was closed and reopened; and the old legal basis was also posted with a newly typed link while the legal-basis field was hidden.
- The three failing checks were on a commit that existed on one machine only (`ad9151d4`). The entry itself says that a normal same-window switch may unmount Capture, and that an actual app switch, external transmission and persistence are unverified. The owner's decision is pending; no product fix was made.

## 2. What I built

One new file, beside `Capture.tsx` and in the style of `Capture.test.tsx` / `CapturePage.test.tsx`:

`packages/ui/src/screens/Capture.libraryChange.test.tsx` (116 lines; the only file in `git diff e8beedbf --stat`).

It uses the existing mocked-service helper `mockCapture()` from `packages/ui/src/test/captureService.ts` with its rule fixtures, Testing Library and user-event. All data is invented. I did not see the lost checks, so this is a re-creation from the list entry, not a copy.

How every test is arranged:

- The screen is mounted once on project `P1` of the "earlier" library and is never remounted; the project ID never changes.
- The test first sends the screen a `library.state` for `lib-1`, as the real service does at the opening of every stream (`apps/library-service/src/routes/libraries.ts:681-702`), so that the screen knows which library it started with.
- The library change is told to the screen the way the service tells it, by `library.state` events, after the mock's answers for `GET /projects` (same project ID, another name) and for the project's rules have been swapped to the "later" library's.
- The test waits until the screen shows the later library's project name and offers "Capture links" again, presses it, and waits until the screen has dealt with the press. The button is disabled from the press until the request it made is answered (`Capture.tsx:893`, `:901`, `:1330`), so after that wait the mock has recorded whatever was sent. No sleeps.
- The assertion reads what the mock received on `POST /projects/<id>/capture` and states the correct behaviour.

The three tests (describe: "Capture screen — a change of library under the same project id (FR-903)"):

1. **"sends nothing typed for the earlier library after another library takes its place"** — a link and a legal basis are typed; then `library.state {open: true, libraryId: "lib-2"}`; press. Expected: nothing posted.
2. **"sends nothing typed for the earlier library after the library is closed and another is opened"** — the same, with `library.state {open: false}` first and then `{open: true, libraryId: "lib-2"}`. Expected: nothing posted.
3. **"sends a link typed for the later library without the legal basis typed for the earlier one, whose field the later library's rules hide"** — only a legal basis is typed for the earlier library (rules: legal basis needed). The later library's rules ask for none; the test first asserts that the legal-basis field is not on the screen. A new link is pasted and captured. Expected: the post carries the new link and no legal basis.

A choice to know about: the list entry says "closed and reopened". I wrote test 2 as closed, then *another* library (`lib-2`) opened, because "nothing typed for the earlier library is sent" is beyond argument only when the library that comes back is a different one. The same library ID closed and opened again behaves the same today (variant V1, section 8); whether that case should drop the draft is a decision (section 9).

## 3. What the runs showed

All runs went through `ao-check`, one at a time, in the foreground. Logs are in `session logs: `.

| Log | Command | Result |
|---|---|---|
| `fr903-check-01-red.log` | `pnpm exec vitest run packages/ui/src/screens/Capture.libraryChange.test.tsx` (first draft) | exit 1; 1 file failed; 3 failed, 0 passed, 0 skipped |
| `fr903-check-02-typecheck.log` | `pnpm --filter @ao/ui typecheck` | exit 0 |
| `fr903-check-03-red.log` | same test file, content of commit `650ddca6` | exit 1; 3 failed, 0 passed, 0 skipped |
| `fr903-check-04-simulated-repair.log` | same test file, temporarily altered (not committed) so that the screen is mounted afresh at the library change | exit 0; 3 passed, 0 failed, 0 skipped |
| `fr903-check-05-temporary-variants.log` | same test file plus five temporary variants (not committed) | exit 1; 8 failed (the 3 committed tests and the 5 variants), 0 passed, 0 skipped |
| `fr903-check-06-red-final.log` | same test file, final content (commit `44ce16f6`) | exit 1; 3 failed, 0 passed, 0 skipped |
| `fr903-check-07-typecheck-final.log` | `pnpm --filter @ao/ui typecheck`, final content | exit 0 |

**Every test failed first.** The failures on the final content (log 06), the same in logs 01, 03 and 05:

1. Test 1 — `AssertionError: expected [ { …(2) } ] to deeply equal []` at line 89. Expected nothing; received one post: `urls: ["https://www.youtube.com/watch?v=earlier-library-video"]`, `options: { legalBasis: "Consent, recorded for the earlier library", transcribeModel: "medium" }`.
2. Test 2 — the same message and the same received post, at line 101.
3. Test 3 — `AssertionError: expected [ { …(2) } ] to deeply equal [ { …(2) } ]` at line 114. The received post has the later link (`…watch?v=later-library-video`) and one line more than expected: `"legalBasis": "Consent, recorded for the earlier library"`.

These are the faults themselves, not accidents of the arrangement: with nothing else changed, mounting the screen afresh at the library change (which drops the draft, as a repair would) turns all three green (log 04). That alteration was made in my own test file only, was never committed, and was undone; the committed file is the one run in log 06.

No test failed only because the machine was busy; none had to be run again for that reason.

## 4. What a person would see

**If the library behind an open Capture screen were replaced by another one that has a project with the same ID, the links and the legal basis typed before would still be in their fields, now under the other project's name. Pressing "Capture links" would queue those links in the newly opened library together with the legal basis written for the earlier one; and where the new library's rules ask for no legal basis, the field is not shown at all, yet the old text still goes out with any new link. In today's app a person changes library only from the Library screen, and going there closes the Capture screen and empties it, so I found no way for a person to get into this position.**

## 5. Does a normal switch of library unmount the Capture screen?

Yes. From reading the code (not run in the app). Short paths in this report are under `packages/ui/src/`; `Capture.tsx` and `CapturePage.test.tsx` are in `packages/ui/src/screens/`.

1. **One screen at a time.** `packages/ui/src/App.tsx:49-74` is one route table, first match wins. `routeFor` (`App.tsx:99-103`) renders the one matching route inside `Shell`, which shows either that screen or, in its place, the locked view (`App.tsx:180-189`). Capture is the route `/capture` (`App.tsx:55`, `navigation.tsx:31`); the library screens are their own route, `/` (`App.tsx:50`, `routes/library.tsx:22`, `:29`, `navigation.tsx:13`).
2. **Every control that closes or opens a library is on another route than `/capture`:**
   - "Switch library" on the Library screen (`screens/Library.tsx:1083-1092`), which asks the service to close the library and shows the chooser (`routes/library.tsx:218-221`);
   - the chooser's open and create (`screens/LibraryChooser.tsx:245`, `:262`; shown only at `routes/library.tsx:194`);
   - "Library not found" and its reconnect (`screens/LibraryNotFound.tsx:79`, `:116`; shown only at `routes/library.tsx:198`);
   - Move library, on its own route `/move-library` (`routes/governance.tsx:40`, `navigation.tsx:27`; the request is `api/governance.ts:407`).

   These are the only callers in the UI of the open, create, close, reconnect and move requests (`api/library.ts:397-405`). The notice at the top of every screen has no button and points to the Library screen (`components/SourceWaitNotice.tsx:24-33`).
3. **Leaving `/capture` discards the draft.** The typed fields are plain component state of `CaptureScreen` (`Capture.tsx:401-421`). Nothing in the Capture code keeps a draft in browser storage (in `packages/ui/src` only `reader/readerHandoff.ts` and `components/FirstUseTools.tsx` use storage). Coming back mounts a new, empty screen (`Capture.tsx:1652`, `:373`).

So a person who switches library in the ordinary way has left the Capture screen, and what was typed there is gone before the other library opens.

**Could a different library be opened while the screen stays mounted, some other way?** I looked for one and found none:

- Only one page shows the app's screens and can talk to the service as the app. The desktop shell gives the connection (address and token) to the main window's builder alone (`apps/desktop/src-tauri/src/lib.rs:178-184`); that window refuses new windows (`lib.rs:186`), and a second launch hands over to the first (`lib.rs:416`). The shell's other windows are not the app's screens: the sign-in window loads outside pages and gets nothing of the app (`apps/desktop/src-tauri/src/library_window.rs:9-16`), and the closing window is a page of its own (`apps/desktop/src-tauri/src/closing.rs:42`). None of the shell's own commands opens or closes the app's library (`lib.rs:418-426`; the commands named after a "library window" belong to that sign-in window).
- The browser extension's token is confined to five routes, none of which opens or closes a library (`apps/library-service/src/server.ts:168`, `:353`). The command-line tool opens the folder with the library engine itself and makes no request to the running service (`apps/cli/src/session.ts:4-17`).
- The service, on its own, only ever reopens the *same* library ID: at start (`apps/library-service/src/state.ts:1236-1271`; another library at the remembered place is refused at `:1256-1259`), and when the library's folder comes back (same file, `:2519-2563`; another library there is said and not opened at `:2555-2557`; `reopenAfterGone` refuses another ID at `:2619-2622`). A finished move opens the library at its new place under the same ID (`apps/library-service/src/routes/libraries.ts:443-466`; when projects are left behind it is the old place that gets a new ID, `packages/library/src/move.ts:1430-1434`); a move is started from the Move library screen.
- Tests 1 and 2 also need the other library to have a project with the same ID. The app's own functions do not produce that between two different libraries: a restore gives fresh IDs (`packages/library/src/repo/restore.ts:570-573`), and a move that leaves projects behind marks the moved projects' old folders, which are then skipped when the remaining library loads (`packages/library/src/move.ts:1417-1432`, `packages/library/src/repo/state.ts:691-694`). A library folder copied by hand keeps both its library ID and its project IDs (`library.json`, `packages/library/src/library.ts:25-33`).

**What can still happen with the screen mounted** is that the same library goes away and comes back (its folder on a disk that is unplugged and plugged in again). The screen then stays, except that for an encrypted project, or one whose kind the page does not know, the locked view takes its place (and so empties it) once the notice says the projects are locked (`App.tsx:165-171`). The screen forgets the library ID at the closing (`Capture.tsx:772-776`), treats the return as a replacement for its reads of the project and rules only (`:780`, `:717-728`), and keeps the typed fields. The draft then goes to the same library — or to whatever now sits at that place under the same library ID, which neither the service nor the screen can tell apart. This part is by reading; the nearest run is variant V1.

How real, then: the screen is written to withstand a change of library under it (it listens for the state, reads the project and rules again, and its page form already drops its draft, `Capture.tsx:1526`), and the social forms are the part that does not follow. That is a true gap in the screen, shown by three red tests. Whether a person can reach it for a *different* library in the shipped app: by my reading, no.

## 6. How sure I am, and what remains unverified

- **Seen in a run:** the three failures (four runs, identical messages), the typecheck passing twice, and the three tests passing once the draft is dropped at the library change.
- **By reading only:** everything in section 5. "No other way" is a negative; I read the UI's routes and callers, the desktop shell and every place in the service that closes or adopts a library, but I did not run the desktop app, and I did not look at development setups (two pages on one service would be such a way wherever a second page can get the UI's token).
- **Not verified at all:**
  - The real service. By reading, `POST /projects/:id/capture` and `/capture-profile` take whichever library is open when the request arrives and find the project by ID alone (`apps/library-service/src/routes/capture.ts:283-290`, `:296-305`), so the post would be accepted; not run.
  - External transmission and persistence. By reading, a given legal basis is taken before the project's default and recorded with the saved source whether or not the rules ask for one (`packages/library/src/capture/link-capture.ts:498`, `:615`); no download and no save was run.
  - The real frames of a folder going and coming back (`libraryFolder` notices rather than `open: false`); not run.
- The mocked service does not send `library.state` by itself at the opening of the stream; the test sends the first one by hand. Without it the screen would not know the earlier library's ID and would not treat the next state as a replacement (`Capture.tsx:780`). With the real service this first state is always sent.

## 7. The smallest repair I would expect

The social forms' typed state should end with the library it was typed for. The screen already decides in two places that the library is no longer the one it knew: where a state says closed, gone, locked or another library (`Capture.tsx:772-776`), and where an open state names a library ID other than the last one (`:780`). At the replacement the links, the options with the legal basis and the mark that a legal basis was refused, the profile fields and any estimate on show would be emptied — or, simpler, the screen's key (`:373`) would take in the library so that it mounts afresh, as it already does for a new service or another project. A plain state of the same library (a lock, a rules edit) has to keep the links form: the existing test at `CapturePage.test.tsx:254-267` requires it. Separately, and enough on its own for the third case, a legal basis would be sent only while its field is shown (`:867` against `:845`). I would expect a few lines in `Capture.tsx`, no change to the service and no new words on the screen. Two limits to settle first: today the screen forgets the earlier library's ID when the library closes (`:774`), so a repair that should keep the draft when the *same* library returns has to remember it across the closing; and no repair keyed on the library ID can notice a copy that carries the same ID.

## 8. Temporary variants (run once, not committed)

To see how far the same behaviour reaches, I ran five more cases once (log `fr903-check-05-temporary-variants.log`). Each was written as "nothing of the earlier draft is sent" and each failed, so the behaviour is there today. They are not in the checkout; the file is `session scratch: variant-B-temporary-variants.test.tsx.txt`.

- **V1** — the same library ID is closed and opened again while the service's answers are another library's: the earlier link and legal basis are posted.
- **V2** — the stream is lost and its next opening names the same library ID: the earlier link and legal basis are posted.
- **V3** — **no library change at all.** Under rules that ask for no legal basis, "Include comments" is ticked (the field appears), a legal basis is typed, the box is unticked (the field disappears), then a link is captured: the hidden legal basis is sent with the link. These are ordinary steps on the one screen, so I expect a person can do this in the app today; it was run against the mocked service only.
- **V4** — an estimate shown for the earlier library stays on the screen after the replacement and "Start" is still offered; pressing it posts `capture-profile` with the earlier address and legal basis.
- **V5** — a profile address typed for the earlier library: after the replacement "Capture profile" posts `capture-estimate` with the earlier address and legal basis.

The simulated repair of log 04 is kept as `session scratch: variant-A-simulated-repair.test.tsx.txt`, and a copy of the committed file as `session scratch: Capture.libraryChange.test.tsx.committed`.

## 9. For the coordinator and the owner to decide

1. **The same library closing and coming back.** The three probes say only that a draft must not reach a *different* library. Today the draft also survives the same library's closing and return (V1, V2), which is arguably what a person wants after a disk was unplugged for a moment. FR-902 is the mirror image: the page form drops its draft on every library state, which the list records as a minor inconvenience (list line 1109). Where the line lies for the social forms is the owner's choice, and it decides whether a repair clears at the closing or only at a replacement.
2. **The hidden legal basis without any library change (V3).** It is the same mechanism as the third probe but needs no library change and, as far as the screen goes, is reachable today. It may deserve its own list number; I have added nothing to the list.
3. **The profile form and the estimate (V4, V5)** are affected in the same way and are not covered by the three committed tests, which follow the brief's three cases. They could be added as probes, or left to the repair's own tests.
4. **The branch is red on purpose.** The three tests fail in `@ao/ui` until the repair; the branch should be joined with that in mind.
5. **My two commits** each have a short body paragraph above the trailers, while the commits already in the records have none; and their author and committer fields carry this environment's configured git identity, which differs from the author on the earlier commits. I did not change git configuration and did not rewrite the commits. Reword, squash or re-author when joining, as the project prefers.
6. Seen while reading, not examined further: the two capture start routes name only the project ID and act on whichever library is open (`apps/library-service/src/routes/capture.ts:283-305`). Nothing in the request says which library the sender meant, so the service cannot refuse a draft meant for another library; today only the screen could.

## 10. Commits, file and logs

Commits on `wip/fr903-failing-check` (in this checkout only, not pushed; working tree clean):

- `650ddca606765995b0dcd998c14f57ece59c22f1` — `test(ui): show that capture links sends an earlier library's draft after the library changes`
- `44ce16f670cb011e5365c2999e03f4f8f090048e` — `test(ui): reword two notes in the library change probes` (comments only; the runs of logs 06 and 07 are on this content)

File created: `packages/ui/src/screens/Capture.libraryChange.test.tsx`. No other file in any checkout was changed.

Logs (all in `session logs: `): `fr903-check-01-red.log`, `fr903-check-02-typecheck.log`, `fr903-check-03-red.log`, `fr903-check-04-simulated-repair.log`, `fr903-check-05-temporary-variants.log`, `fr903-check-06-red-final.log`, `fr903-check-07-typecheck-final.log`.

What I could not do: nothing in the brief was left out. Not attempted, because the brief does not allow it or does not ask for it: any repair, the whole UI suite, a run against the real service or the desktop app.
