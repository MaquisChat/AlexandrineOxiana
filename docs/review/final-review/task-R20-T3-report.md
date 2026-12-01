# R20 T3 — the notice on every screen (FR-783): implementer's report

Worktree `.claude/worktrees/kg-4`, branch `r20-t3-notice`, base ed9d4b6 (build request 19). Head commit: **daa912b** `feat(ui): a notice on every screen when saving waits on a silent file (FR-783)`. Not pushed. `git status --short` is empty.

## What was built

| Step | File:line | What |
|---|---|---|
| Shared type | `packages/shared/src/api/sources.ts:219` | `export interface SourceWaitView { id; projectId; project; folder?; stopping }`, as in the plan's T3 "Produces". |
| API | `packages/ui/src/api/sourceWait.ts` (new) | `sourceWaitApi(client).stop(id)` → `POST /libraries/source-wait/stop { id }` → `{ stopped }`; `sourceWaitOf(data)` checks the view field by field (anything else is "no wait"). |
| Client | `packages/ui/src/api/client.ts:47` | `EventType` gains `"source.wait"`. |
| Client | `packages/ui/src/api/client.ts:139` | `STREAM_LISTEN_AGAIN_MS = 2_000`: the pause the screens' own streams already use before opening again (Library.tsx:425 `setTimeout(…, 2000)`, routes/governance.tsx:48 and routes/reader.tsx:81 `LISTEN_AGAIN_MS = 2_000`). Those three keep their own local constants: I did not edit their files (other agents work in Library.tsx). |
| Component | `packages/ui/src/components/SourceWaitNotice.tsx` (new) | The notice. Its stream loop (:104-125) is governance.tsx:83-115's: `client.events({ openWithinMs: STREAM_OPEN_TIMEOUT_MS, quietWithinMs: STREAM_QUIET_TIMEOUT_MS })`, and after a loss, an end, a failure to open or a silence past the limit, a pause of `STREAM_LISTEN_AGAIN_MS` (the pause's listener removed when its timer fires). `library.state` sets the wait from `sourceWait`, `open: false` clears it (:87-91); `source.wait` sets it (:92-103); a lost/ended stream clears it (:115). N3 is said only when `{ wait: null, ended: "given-up" }` follows a stop that THIS window asked for the wait then shown (:97-102), and only on the screen (path + query) it was said on (:76-79). The `role="status"` region is always rendered (:154), with `ao-banner ao-banner--warn` only when it has something to say. Project and folder names through `UserText`. N2 only when `?project=` names the wait's project AND the service gave a folder; else N1 (:150). "Stop waiting" (:130-148): one request per wait (a ref guards a double click), "Stopping…" and `aria-disabled="true"` while asked or when the service says `stopping`; `{ stopped: false }` or a failure offers the button again, and only for the wait it was asked for (a stale answer changes nothing of a later wait). |
| App | `packages/ui/src/App.tsx:85` | `<SourceWaitNotice client={client} loc={loc} />` first in `routeFor`'s fragment, above "Back to library". It is at the same position on every route, so it stays mounted (one stream) across navigation. |
| Harness | `packages/ui/src/test/service.ts:24`, `:67` | The default `GET /events` handler (`openSilentEvents`): a stream that sends nothing and stays OPEN until the request is aborted, then ends (R735 ruling 4 i). |
| Harness | `packages/ui/src/test/msw-extension.ts:22` | The same default for the extension screen's own MSW server (port 4318): `ExtensionPairing.test.tsx` renders `<App` there and asserts that no request is unhandled. Not named in the plan's file list; needed for that test to pass unchanged. |

## Tests (all written first; each failed first)

`packages/ui/src/components/SourceWaitNotice.test.tsx` (14 tests). First run against a stub component that rendered an empty region: 14 failed (no stream was opened, no sentence). Then 14 passed.
- "no wait: an empty status region and no button"
- "a wait shown on another project's screen: N1 with the project's name as user text, no folder; document.activeElement is unchanged" (an Arabic project name; exactly one `dir="auto"` element, holding it; focus on another button is kept)
- "on that project's own screen (?project=): N2 with the folder" (and N1 on its own screen when the service gives no folder)
- "Stop waiting: one POST with the id on a double click; the button reads Stopping… and is disabled" (body `{ id: "w-1" }`; a further click sends nothing; focus stays on the button)
- "{ stopped: false } (the wait had ended meanwhile): the button is offered again" (added)
- "stopping true from the service: Stopping… with no request"
- "wait null with no 'ended': the notice goes with no sentence"
- "a give-up this window did not ask for (a lock, the close): the notice goes with no sentence" (added)
- "after this window's stop, ended 'given-up': N3; gone after a navigation" (stays on a re-render of the same screen; gone after leaving it and does not return; the stream was opened once)
- "a lost stream clears the notice; the reopened stream's library.state brings it back"
- "library.state open: false clears it"
- "a stale stop answer, after the wait it named was replaced, changes nothing of the new wait" (added)
- "no library open (the chooser) › the stream stays open: no sentence, and no second opening"
- "no library open (the chooser) › a stream that ends at once is opened again no faster than the screens' own pause" (default pause, measured ≥ 1.9 s between openings; no sentence)

`packages/ui/src/App.test.tsx`, new describe: "the notice shows on the About screen" (N1 at `/about?project=p1`, the region before "Back to library" in document order, focus not moved). Failed first (no button), then passed.

## What `GET /events` answers when no library is open (ruling 4 ii)

Read in `apps/library-service/src/routes/libraries.ts:646-662` and `src/state.ts:1980-1982`: 200 with `text/event-stream`; its first frame is `library.state` with `{ open: false }`; then the stream stays open with the 25 s keep-alive. The notice reads `open: false` as "no wait" and says nothing; a stream that stays open is never opened again (no keep-alive is missed, so the 60 s quiet limit is not reached). Even a stream that ended at once would be opened again only after the 2 s pause. Both proved by the two "no library open" tests above.

## Event streams open on each screen after this change

The App-level stream is `SourceWaitNotice.tsx:109`, mounted by `App.tsx:85` on every screen while there is a service connection (without one only Appearance is shown, with no stream).

| Screen | Streams open | Openers |
|---|---|---|
| Library chooser (no library open) | 1 | App |
| Library | 2 (3 for a moment after "Show in the reader") | App; Library.tsx:374 (WorkLines is fed by it, Library.tsx:1106); the find's watch readerHandoff.ts:111 starts at Library.tsx:583 and goes on into the reader |
| Reader | 2, **3** while a find handed over from the library waits (≤ 60 s) | App; routes/reader.tsx:314; readerHandoff.ts:111 |
| Import wizard | 1, 2 on its run step | App; screens/import/StepRun.tsx:106 |
| Review queue | 1 | App |
| Governance, Fieldwork | 2 | App; routes/governance.tsx:91 |
| Audit log, Move library, Missing files | 1 | App |
| Transcript | 2 | App; screens/TranscriptViewer.tsx:576 |
| Capture | 2 | App; screens/Capture.tsx:704 (WorkLines fed, Capture.tsx:1396) |
| Find | 2 | App; screens/FindAcquire.tsx:601 |
| Watched folders | 2 | App; screens/WatchedFolders.tsx:430 |
| Zotero sync | 2 | App; screens/ZoteroSync.tsx:370 |
| About, Appearance, Your library, Search sources, Tools, Extension pairing | 1 | App |

**Largest count on one screen: 3** (the reader while a handed-over find waits; the library for the instant before it navigates there). Ordinary largest: 2.

## Researcher-visible sentences (new; R735 ruling 7, word for word)

- N1: "The app is waiting for a file that is being brought into “{project}”. Its folder has not answered for more than 30 seconds, and until it does, nothing can be saved in any project. A file on a network or cloud drive may still be on its way."
- N2: "The app is waiting for a file from the folder “{folder}” that is being brought into “{project}”. The folder has not answered for more than 30 seconds, and until it does, nothing can be saved in any project. A file on a network or cloud drive may still be on its way."
- N3: "The app has stopped waiting for that file. Nothing of it was saved."
- Button: "Stop waiting" (accessible name "Stop waiting for the file being brought into {project}"); then "Stopping…".

Exported as `N1_PARTS`, `N2_PARTS`, `N3_TEXT`, `STOP_WAITING`, `STOPPING`, `n1Text`, `n2Text`, `stopWaitingName`.

## Existing tests changed

None changed. Two harness files gained a default handler (`test/service.ts`, `test/msw-extension.ts`); `App.test.tsx` gained one test. No test that counts `/events` openings broke.

## NEEDS A RULING

None blocking. Two small choices, made and open to a ruling:
1. **The button while stopping** uses `aria-disabled="true"` (the click ignored), not the `disabled` attribute, so focus is not dropped to the page when the button the person just pressed turns to "Stopping…" (as WatchedFolders.tsx:1238 does). While stopping, its accessible name is its text, "Stopping…", not "Stop waiting for the file…" (a name that no longer matches what is shown).
2. **A stop that fails or answers `{ stopped: false }`** says nothing new: the button is offered again and the notice still says why saving waits. A failure sentence would be a new sentence the plan does not fix.

## Anything the plan did not expect

- The plan says the Transcript screen opens no stream (1.C); it does: TranscriptViewer.tsx:576.
- `ExtensionPairing.test.tsx` renders `<App` against its own MSW server (`test/msw-extension.ts`, port 4318) and asserts no unhandled request; that harness needed the default `/events` handler too.
- The plan's list of `<App` test files names four that do not render `<App` or `routeFor` (dialogs.r145, theme/AppearanceProvider, pathFields.shell, AppearanceSettings), and misses seven that do (screens/About, WatchedFolders, FindAcquire, routes/transcript, routes/tools, routes/reader.find, routes/reader render `routeFor` or `<App`). All were run.
- There is no shared constant for the 2 s reopening pause; each screen has its own literal. I added `STREAM_LISTEN_AGAIN_MS` in client.ts with the same value rather than edit those screens.

minor (deferred): Library.tsx, governance.tsx and reader.tsx could take `STREAM_LISTEN_AGAIN_MS` instead of their own `2000`/`LISTEN_AGAIN_MS` (outside this task's files).

## Runs (single files, `nice -n 10`, `--testTimeout 120000`; last summary line)

New/changed: SourceWaitNotice.test.tsx 14 passed (14); App.test.tsx 17 passed (17).
Rendering `<App` / `routeFor`: reachability 3 passed (3); screens/About 18 passed (18); YourLibrary 60 passed (60); SearchSources 42 passed (42); WatchedFolders 66 passed (66); NewProject.outcome 26 passed (26); FindAcquire 236 passed (236); ZoteroSync 61 passed (61); ExtensionPairing 72 passed (72); routes/transcript 4 passed (4); routes/tools 10 passed (10); routes/reader.find 22 passed (22); routes/reader 13 passed (13).
Listed by the plan, not rendering `<App`: dialogs.r145 42 passed (42); theme/AppearanceProvider 14 passed (14); pathFields.shell 5 passed (5); AppearanceSettings 26 passed (26).
Screens with streams on the changed harness: api/client 46 passed (46); MissingToolNotice.hookups 8 passed (8); WorkLines 54 passed (54); routes/library 15 passed (15); routes/reader.firstReads 7 passed (7); Capture.firstReads 15 passed (15); LibraryChooser.lostCreate 2 passed (2); NewProject 14 passed (14); NewRecoveryCode 12 passed (12); Reader 59 passed (59); SourceDetail.firstReads 10 passed (10); TranscriptViewer.firstReads 12 passed (12); TranscriptViewer 80 passed (80); governance.firstReads 37 passed (37); Library.dismiss 4 passed (4); Library.firstReads 18 passed (18); Library.notices 4 passed (4); Library.reader 9 passed (9); Library.recheck 12 passed (12); Library.zotero 15 passed (15); Library 53 passed (53).
`lint:css` clean; `lint:colours` "ok: no hard-coded colours in src/**/*.ts(x)"; `@ao/ui typecheck` and `@ao/shared typecheck` clean.
No browser (end-to-end) run, as instructed. No permission refusals.
