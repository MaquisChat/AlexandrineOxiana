# R20 T3 — "the notice on every screen" (FR-783): review

Worktree `.claude/worktrees/kg-4`, branch `r20-t3-notice`, range `ed9d4b6..daa912b`. Reviewer did not build it.

## Verdict: READY WITH FIXES

## Important

**I1. Focus is dropped to the page when the button the person is on goes away.** `packages/ui/src/components/SourceWaitNotice.tsx:155-185`. The button is unmounted whenever the notice changes to N3 (`given-up` after this window's press), to nothing (the file answered, `library.state` `open: false`, a lost stream, line 115), and `document.activeElement` becomes `document.body`. Probe (written and removed): focus on "Stop waiting", then `source.wait { wait: null }` → `activeElement` BODY; press "Stop waiting" (focus stays on it, "Stopping…"), then `{ wait: null, ended: "given-up" }` → N3 shown, `activeElement` BODY. This is the commonest path: the person presses, waits, and the button they pressed vanishes under them. No test covers it (the "N3" test checks only that the button is gone). Smallest fix: before the button leaves (a `useLayoutEffect` on `wait`/`stoppedOn`, or keep a ref and check `document.activeElement === buttonRef.current` before `show()`), if it held focus, move focus to the next focusable thing after the region (the "Back to library" link where the route has one, otherwise the screen's first heading/landmark with `tabIndex={-1}`); never to the live region. Pin it with `document.activeElement` in the N3 test and in "wait null…".

**I2. A stop request that fails is silent (the coordinator's ruling: it must not be).** `SourceWaitNotice.tsx:142-148`. Today a rejected `api.stop` (a 503 with the service's own sentence, a network failure) calls `offerAgain`: the button reads "Stop waiting" again and nothing is said. Probe: `POST /libraries/source-wait/stop` → 503 `{ error: { message: "The service is busy." } }`; the region afterwards holds only N1 + "Stop waiting". Smallest change: a state `failed?: { id: string; text: string }`; in the rejection handler, if `askedRef.current === w.id`, set `{ id: w.id, text: (err instanceof ApiClientError && err.message from the service's `error.message`) || "Waiting could not be stopped." }` (the service's own sentence, not `errorText`, which prefixes a lead, FR-779); render it inside the region after the button, the service's sentence through `UserText`; clear it in `show()` when the next view is absent or has another id or another `stopping`, when the stream is lost, and at the start of `press()`. Tests: the service's sentence shown, the fallback for a network failure, cleared on a new wait / end / press, and a late failure of wait A shows nothing over wait B.

## Minor

- **M1. The App test's focus assertion is empty.** `packages/ui/src/App.test.tsx:268` `expect(document.activeElement).toBe(document.body)` with nothing ever focused: it cannot fail. Focus a control first (as the component test does with "Elsewhere").
- **M2. `offerAgain`'s id check is untested.** `SourceWaitNotice.tsx:138`. It matters when A is pressed, replaced by B, B pressed, and A's late failure/`stopped: false` then clears B's "asked" (B's button offered again while B's stop is in flight: a second request). The test "a stale stop answer…" does not reach it (mutation below). Add that sequence as a test.
- **M3. The quiet-limit branch has no test in this file.** No test gives `streamQuietMs`; a stream that stays open and silent past the limit is given up, the notice cleared and the stream reopened after the pause (probe: `streamQuietMs=300`, `listenAgainMs=400`: cleared, reopened 400 ms later, the wait back), but nothing pins it.
- **M4. A third copy of the two-second pause.** `api/client.ts:139` `STREAM_LISTEN_AGAIN_MS` is new, while `routes/governance.tsx:48`, `routes/reader.tsx:81` and `Library.tsx:425` keep their own `2_000`/`2000`. Same value, same helpers (`client.events` with `STREAM_OPEN_TIMEOUT_MS`/`STREAM_QUIET_TIMEOUT_MS`), so not a second set of rules in behaviour, but ruling 4's "no second set" is met by coincidence. Fix: the three screens import the constant (one line each) when Library.tsx is free.
- **M5. The harness copies `openSilentEvents` into `test/msw-extension.ts:22-37`** instead of sharing it. Harmless; one helper would do.
- **M6. On the library screen the shown notice makes the page taller than the window.** `.ao-library { min-height: 100vh }` (`components/library.css:170`) sits under the notice, so a page that fitted now scrolls by the notice's height; and `.ao-banner` has no side margin, so the notice runs edge to edge above the library's padded header. Cosmetic; only a real window shows how it looks.

## Checked and holding

- **Stream rules (1).** The loop is governance.tsx:83-115's (same `client.events` options, same pause shape with its listener removed when the timer fires). A lost stream clears (mutation M3 below); the reopened `library.state` brings it back. The client counts the 25 s keep-alive against the quiet limit (`api/client.ts` R641 D2), so an open healthy stream is never given up; R659/R707's "what proves a connection" governs a screen's "updates unavailable" sentence, which the notice never shows. **No library open:** the service answers 200 + `library.state { open: false }` then keeps the stream open (`apps/library-service/src/routes/libraries.ts:646-662`, `state.ts:1980-1982`, read). Both chooser tests fail when broken (mutations M4, M5b).
- **Out of order (2).** Probes: A pressed, replaced by B (other id, other project), A's late `true` → B's button "Stop waiting", B's later `given-up` → no N3; A's late failure → B untouched; pressed, stream lost, reconnect still carrying A → "Stopping…" back, then `given-up` → N3 (correct: this window asked); a double `given-up` → N3 stays, nothing else.
- **N3 only where true (3).** Probe: pressed, the file answered by itself (`wait: null`), then a `given-up` → nothing said. A give-up this window did not ask for → nothing (tested; mutation M1). Gone after a navigation (tested).
- **Words (5).** N1, N2, N3, the accessible name and "Stopping…" compared by script with section 6 ruling 7: identical. Project and folder through `UserText`. Folder only when `?project=` equals the wait's `projectId` (mutation M6; probe: `?project=P2` vs `p2` → N1); the library route keeps the project in its address (`routes/library.tsx:196`), so N2 shows there.
- **One request (6).** Probe with the requests kept: Enter held (8 repeats), Space twice, then a double click, with the answer held → 1 request, body `{ id: "w-1" }`. `stopping: true` sends none (tested).
- **Harness (7).** `onUnhandledRequest: "error"` never failed a test here: `App.test.tsx` and `routes/tools.test.tsx` pass today with 5 and 8 unhandled requests logged (`/zotero/sync`, `/projects/p1/retention`, …, pre-existing). So the default `/events` handler removes noise, not a guard. Probe: after unmount the default stream's request signal is aborted and only one request was made (the handler ends). No existing test changed.
- **Every window (8).** Only `index.html` renders `App` (`main.tsx`); the reader is a route of that window; the other windows are the closing page (static, no service: `closing.html`) and the library browser window (an external site, `library_window.rs:2128`). Every `ROUTES` entry goes through `routeFor`, so all screens have it; without a service only Appearance shows, with no stream.
- **Streams (9).** My count by reading every `events(` caller: library 2 (App + Library.tsx:374; WorkLines fed, Library.tsx:1106), 3 for the moment of "Show in the reader" (Library.tsx:583); reader 2, 3 while a handed-over find waits (readerHandoff.ts:111); Capture 2 (App + Capture.tsx:704; WorkLines fed); import run step 2 (App + StepRun.tsx:106). Agrees with the report.
- **Layout and tokens (10).** The empty region has no class (0 height, no margin); the notice is in flow above "Back to library", not positioned, so it covers nothing. `lint:css` clean; `lint:colours` "ok: no hard-coded colours in src/**/*.ts(x)".

## Mutations (each restored)

| Mutation | Result |
|---|---|
| M1 N3 without "this window asked" (`:99`) | "a give-up this window did not ask for" fails |
| M2 no double-press guard (`:133`) | "one POST … on a double click" fails |
| M3 a lost stream does not clear (`:115`) | "a lost stream clears the notice…" fails |
| M4 no pause before reopening | "a lost stream…" and "…no faster than the screens' own pause" fail |
| M5 `open: false` ends the stream, reopened at once | OOM crash of the run (tight loop) |
| M5b `open: false` ends the stream, reopened after 50 ms | both chooser tests fail |
| M6 folder shown whatever the project | 4 tests fail |
| M7 notice removed from `routeFor` | App "the notice shows on the About screen" fails |
| M8 `offerAgain` without its id check (`:138`) | all 14 pass (see Minor M2) |
| M9 "Stopping…" for any asked id, not this wait's | "a stale stop answer…" fails |

## Runs (single files, `nice -n 10`)

SourceWaitNotice 14 passed; App 17; reachability 3; routes/reader.find 22; routes/reader 13; routes/tools 10; routes/transcript 4; screens/About 18; ExtensionPairing 72; FindAcquire 236; NewProject.outcome 26; SearchSources 42; WatchedFolders 66; YourLibrary 60; ZoteroSync 61 — all passed.

## Browser run

`nice -n 10 pnpm e2e -- --app-only e2e/library.spec.ts --trace off` (it built the UI with this branch): **12 passed (3.2m)** — Chromium and WebKit, scenarios 1, 2 (attach a PDF by typing its path into the drop area), 5, 7, FR-756 A, FR-754 each passed in both. No wait was provoked (T2 not built), so this proves the extra App-level stream does not starve the library screen's requests, not the notice itself.

## Not checked

- How VoiceOver in WebKit announces the region filling, and the look of the shown notice in a real window (no screenshot taken).
- The real service's `source.wait` / `sourceWait` (T2 is not built): the tests mock the shapes of T2's "Produces".
- WebKit's per-host connection limit beyond what the one browser run shows.

## Second look (after 46d7068)

### Verdict: READY

No new Critical or Important finding. 3 new Minors, below.

### What holds (each checked with my own probe, mutation or run)

- **I1.** The fix's 12 focus cases plus the heading case are in `SourceWaitNotice.test.tsx:342-407`. They cover four ways the button leaves (N3, the file answered, `open: false`, a lost stream), each with focus on the button, on another control and on the body. With the call to `focusAfter` removed (`:109`), the 4 "on the button" cases and the heading case fail. Focus is never put in the live region.
  - **A modal dialog open** (probe: the root made `inert`, focus inside a portalled `role="dialog"`, then the notice goes): focus stays on the dialog's button. The move happens only when the button itself held focus, and while a dialog is open the screens' dialogs make the root inert and keep focus inside, so focus is never pulled out of a dialog.
  - **Focus on the button when the root becomes inert without focus moving** (probe): focus goes to "Back to library" behind the inert root. A real browser refuses focus on an inert element, so focus would fall to the body. No dialog in the code opens without moving focus in (DialogShell, ReasonDialog, PendingWritesDialog, Capture), so this cannot happen today.
- **I2.**
  - The three sentences:
    - the service's own words through `errorText`;
    - "The library service could not be reached." after a network error;
    - "Waiting could not be stopped." for any other failure.
  - Cleared on another wait id, on a change of `stopping`, when the wait ends, when the stream is lost and on a new press. Each case is tested; with `setFailed` turned into a no-op, all 8 tests fail.
  - A late failure of wait A shows nothing over wait B: tested, and the rejection's guard checks both `askedRef` and `waitRef`.
  - **N3 and the failure never show together.** The failure is rendered only inside the wait branch (`:231`) and N3 only when there is no wait. A failure that arrives after N3 is dropped by the guard, because `waitRef` is then undefined. If a failed request in fact stopped the wait, the later `given-up` says nothing (the window's "asked" mark was cleared by the failure): the notice just goes. Nothing contradicts itself.
- **M2 and M3.**
  - With `offerAgain`'s id check removed (`:182`), both "answers that come late" cases fail.
  - With `quietWithinMs` dropped from the loop, "the quiet limit" fails after 3 s.
- **M4.** `governance.tsx:48` and `reader.tsx:81` now read `LISTEN_AGAIN_MS = STREAM_LISTEN_AGAIN_MS`, and `Library.tsx:424` uses `STREAM_LISTEN_AGAIN_MS`; the constant is `2_000` (`client.ts:139`). Nothing else changed in those files. Their test files pass: routes/governance 26, governance.firstReads 37, routes/reader 13, reader.firstReads 7, reader.find 22, routes/library 15, and Library 53, firstReads 18, dismiss 4, notices 4, reader 9, recheck 12, zotero 15.
- **M5.** `msw-extension.ts` imports `openSilentEvents`; ExtensionPairing 72 passed.
- **M6.** `.ao-banner.ao-source-wait { margin: var(--space-2) var(--space-3) }` uses tokens only, and two classes outrank `.ao-banner`'s margin. The empty region still has no class.
- **App test.** "Back to library" is focused before the notice appears, and the test asserts it keeps focus, so the assertion can now fail.
- **Runs** (single files, `nice -n 10`): SourceWaitNotice 39/39, App 17, reachability 3, reader.find 22, reader 13, tools 10, transcript 4, About 18, ExtensionPairing 72, FindAcquire 236, NewProject.outcome 26, SearchSources 42, WatchedFolders 66, YourLibrary 60, ZoteroSync 61; all passed. `@ao/ui typecheck` clean; `lint:css` clean; `lint:colours` ok; `git status --short` empty. No browser run (not asked for).

### Minor (new)

- **M7. `focusAfter` tries one candidate and never checks that it took focus** (`SourceWaitNotice.tsx:52-70`). The selector matches elements a browser will not focus: `[hidden]`, `display: none`, inside an `inert` subtree or a closed `<dialog>`, `input[type=hidden]`, and `aria-hidden` with `tabindex=0`.
  - In jsdom (probe): with an `input type="hidden"` as the first match, focus fell to BODY although "Back to library" followed it.
  - jsdom also focuses `[hidden]`, `display:none`, inert and closed-dialog elements that a real browser would refuse, which again leaves the body.
  - Today the first match after the notice is always visible: "Back to library" on every `back: true` route, and the library header's first button on the library route. So the fault is latent, not live.
  - Smallest fix: walk the candidates in order, skip `el.closest("[hidden],[inert],dialog:not([open]),[aria-hidden='true']")` and `input[type=hidden]`, call `el.focus({ preventScroll: true })`, and stop at the first one where `document.activeElement === el`; only then fall back to the heading.
- **M8. The move can scroll the page.** `next.focus()` and `home.focus()` are called without `{ preventScroll: true }`. If the person pressed "Stop waiting" and then scrolled down, focus moving to "Back to library" when N3 appears jumps the page back to the top. jsdom cannot show this; it is from reading. Fix: `focus({ preventScroll: true })`.
- **M9. Stray `tabindex` and an unbounded search.**
  - The heading fallback leaves `tabindex="-1"` on the `h1` for good. Probe: it was still there after blur. It is harmless to screen readers (role and level are unchanged), but the heading now takes focus on a mouse click and may show a focus ring. Fix: remove it on `blur` (once) when the script added it.
  - The search runs over the whole `document`, not the current screen. Probe: with nothing focusable left in the screen, focus went into a portal appended to `<body>` after `#root`. Fix: restrict the search to `region.parentElement` (the App's root).
