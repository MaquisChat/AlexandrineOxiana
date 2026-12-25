# Long answers on a Mac (FR-1071): what a person meets, and one repair in the middle

> Written 25 December 2026 UTC for FR-1071 (R1171 (3)) by a planner, after two searches and a second reader who tried to refute them. Paths are those of the repository at `bf87010e`. "(session folder)" was a folder on that session's machine and is gone; it held the planner's four small programs and their outputs. Nobody has tried any of this on a Mac.

Code read at commit bf87010e in `the repository` (paths below are relative to it); records in `docs`. Nothing in any repository was changed; no test, build, typecheck or browser of the repository was run. **Nobody has tried any of this on a Mac.**

Marks: **[V]** I ran it: four small programs of my own, loopback only, times scaled (200 ms stand for 20 s, 600 ms for the Mac's 60 s), in `(session folder)/long-answers/plan/` (`late-wrap2.mjs`, `late-wrap3.mjs`, `late-wrap.mjs`, `xhr-send.mjs`, their outputs beside them; they load the repository's installed web framework as a library and nothing else of it). **[R]** read in the code or in public source. **[I]** inferred. Every size is an estimate [I].

## 1. In short, for the owner

On a Mac with macOS 15, the oldest system the app supports, the app's window gives up every question to the app's own service that gets no answer for 60 seconds. The page then says **"The library service could not be reached."** That is untrue: the service is running, it goes on with the work, and nobody sees it. On macOS 26 and later the limit is most probably gone (the makers of the Mac's web engine removed it in July 2025). So it may never show on a Mac with macOS 26 and still meet every researcher on macOS 15.

What a person meets, the most likely first:

1. **A profile cannot be captured.** Before "Start" the app reads the list of the profile's posts. For an Instagram profile of more than about ten pictures that takes longer than a minute, so "Start" never appears.
2. **A larger import cannot be started.** "Scan" of some hundred PDFs, of recordings on an external disk, or of a Zotero library of some thousand entries takes longer than a minute, so "Next" never appears.
3. **Dropped files seem to fail.** Some dozen PDFs in one drop, or one long recording from a card: the page says the service could not be reached. The files still come in, but what became of each one is never shown, and "Stop attaching" is gone.
4. **In a large library the page says "failed" while the thing is being done:** "Back up now", "Undo import" ("The import was not undone."), deleting a tag or collection, unlocking a large project, opening a library on an external drive, rebuilding, deleting the old copy after a move. The worst: destroying raw files, which cannot be undone, goes on while the screen still shows them as due.
5. **Pressing again makes it worse** in some places: the scan, the backup and the rebuild are done a second time, and opening starts from the beginning.

No file is lost or damaged by this; at worst something is made twice (a second backup, a second project). Wrong is what the screen says, and that the first two things cannot be done at all above that size.

The repair is one small piece in the middle, between the page and the service: while the service is still working it sends a sign of life every 20 seconds, so the window keeps waiting and the true answer arrives. It needs no new words on any screen. Before it is built, a test on GitHub's Mac (macOS 15) shows the fault and shows that the sign of life cures it; that needs nothing from you.

Two answers from you would help: which macOS version your Mac runs (Apple menu, About This Mac), and about how long "Scanning…" stood there on 17 November, when you imported your Zotero library.

## 2. The standing cases

The limit counts silence, not length: 60 s without one byte, before the answer or between two pieces of it (Apple's rule; by its source WebKit keeps it for `fetch` on macOS 15 and older; details in the check). macOS 15.0 is the app's stated minimum (`apps/desktop/src-tauri/tauri.macos.conf.json:7`). The interface asks with one plain `fetch` and makes of the failure "The library service could not be reached." (`packages/ui/src/api/client.ts:320-342`, sentence 167) [R]. The service has no time limit of its own and sends no byte before an answer is whole; only the stream helper begins an answer by hand (`apps/library-service/src/routes/libraries.ts:69-72`) [R]. A request that is cut does not stop the work, except in rows 10 and 22.

The facts of the code were read by the two searches and read again by the check; rows with * I read again myself. "Large" means only in a large library or with large files.

| # | What the person does; request (route file under `apps/library-service/src/routes/`) | Longer than 60 s when | On such a Mac today | How often |
|---|---|---|---|---|
| 1* | Capture: the list before "Start"; `POST /projects/:id/capture-estimate` (downloads.ts:53-84) | Instagram: about ten pictures (the neighbouring track measured 3 posts of three pictures at 70 s); from about 70 posts once FR-1035 is built. YouTube, TikTok: some hundred videos (their lists are empty today, FR-1006) | "Asking Instagram for the list of posts…", "Still asking … A long list can take a few minutes.", then the sentence. No "Start", no schedule: it cannot be captured. The listing goes on and holds that platform's lane | ordinary |
| 2* | Import: "Scan"; `POST /projects/:id/import/dry-run` (import.ts:89-100) | some hundred to 2,000 PDFs; a few GB of recordings from an external disk; some thousand Zotero entries | No "Next": the import cannot be started. A second press runs a second whole scan beside the first | ordinary |
| 3* | Files dropped on a project; `POST /projects/:id/attach` (sources.ts:467-497) | 15 to 50 PDFs in one drop; one PDF while a lookup service is silent (about 87 s); one recording of some GB from a card | What became of each file is lost, "Stop attaching" goes, the list is not read again (Library.tsx:915-933). The files come in unseen; nothing is doubled | ordinary |
| 4 | Any save while one long change is written (one change at a time in a library, `packages/library/src/repo/state.ts:549-626`): highlights, tags, transcripts, review decisions; also reading saved comments (sources.ts:263-287) | behind the copy of a file of several GB from a slow disk, a bulk edit, a deletion, a destruction | The save is made later, unseen. A highlight or tag made again may then be there twice (not checked) | large |
| 5 | New project behind such a change; `POST /projects` (projects.ts:135-161) | as row 4 | "…the project was not created, so nothing was changed. You can create it again." (NewProject.tsx:351): untrue. Two projects; the first one's recovery code is never shown | rare |
| 6 | Review queue: "Select all", then an edit; `POST /review/bulk-edit` (review.ts:267-276) | some hundred to 1,500 entries | The rows stay as they were; the edits go on and hold up every other save; a second press does all again | large |
| 7 | Create, open, close, reconnect a library (libraries.ts:140-155, 172-184, 186-192, 215-241) | a slow, external or network disk; a library still closing; reconnect's sample and index | The library opens unseen. A second press starts over (`apps/library-service/src/state.ts:1301-1320`). "Wait for the drive" ends with the sentence | large |
| 8 | "Undo import"; `POST /imports/:batchId/undo` (import.ts:195-217) | some hundred to 1,500 sources | "The import was not undone." while it is being undone (StepReport.tsx:500) | large |
| 9* | "Back up now"; `POST /projects/:id/backups` (projects.ts:223-233) | a project of 2 to 5 GB | The backup is made and not said; a second press makes a second one (GovernanceSettings.tsx:972) | large |
| 10* | Missing files: the check, a stream; `GET /libraries/integrity` (libraries.ts:531-581) | tens of thousands of sources on a slow disk; one sampled file of many GB | Cut. Here the check really stops (567), so it can never finish | large |
| 11 | Delete a collection, a tag, a workspace tag (sources.ts:547, 574, 600) | 500 to 2,500 sources that carry it | It stays on the screen; every other save waits behind the deletion | large |
| 12* | "Rebuild library from folder"; `POST /libraries/rebuild-index` (libraries.ts:682-695) | 5,000 to 10,000 sources | The sentence; a second press waits and then rebuilds everything again (685) | large |
| 13 | Missing files: search and relink; `POST /libraries/relink` (libraries.ts:669-679) | a few GB of found files; a very large folder | The list of what was put back and what was left out is lost | large |
| 14 | "Destroy permanently"; `POST /projects/:id/retention/destroy` (governance.ts:321-354) | some GB of raw files, or many hundred files | The dialog closes, the sentence appears, the files still stand as due while they are destroyed for good (GovernanceSettings.tsx:1718-1733) | rare, serious |
| 15 | Move: the check of the new place; `POST /libraries/move/plan` (libraries.ts:243-254) | only a library on a network disk | No plan, so no "Move library" | rare |
| 16* | Move, a stream; `POST /libraries/move` (libraries.ts:283-503) | while running work is paused; one file of many GB | Already covered: the screen asks `move/status` (508-512). Progress is gone; after 30 minutes of asking it gives up (MoveLibrary.tsx:41, 130) | large |
| 17* | "Delete old copy"; `POST /libraries/move/delete-old` (libraries.ts:514-529) | about 6 GB on an external disk, tens of GB inside | Never told that the old copy is gone; a second press says "That confirmation is not valid…" (517) | large |
| 18 | Watched file: bring in the new version (watched-folders.ts:862-891) | a file of some GB; a silent lookup | "The library service did not answer. Nothing was changed." (`packages/ui/src/components/WatchOrigin.tsx:47`): untrue | rare |
| 19* | Unlock a project; `POST /projects/:id/unlock` (projects.ts:163-177) | about 5,000 sources with text | The card still says "… is locked" though the project is open; a second press loads it again | large |
| 20 | Resume an import (import.ts:140-192) | thousands of sources on a slow disk | The sentence, though the import goes on | large |
| 21 | "Look up again" (review.ts:243-265) | only while a lookup service is silent | The result is written unseen | rare |
| 22* | "Search for library", a stream; `POST /libraries/locate` (libraries.ts:194-213) | thousands of folders on slow drives | Cut, and the search ends (205); the screen then says the search finished and found nothing (by the interface search) | rare |
| 23* | "Update capture tools", and their versions (capture.ts:340-348) | a line slower than about 5 Mbit/s | "The capture tools could not be updated." (Capture.tsx:282), though they are | rare |
| 24 | Keys for Zotero, Elicit, OpenAlex (search-settings.ts:153-188) | only if the Mac asks for the login password and the person takes over a minute (shown by nobody) | The key is stored; the page says none is | rare |
| 25 | Review: decide "merge"; `POST /review/:itemId/decide` (review.ts:183-195) | a source with some GB of files on a slow disk | Not read (missed by both searches, named by the check) | large |
| 26 | Zotero sync: stop (zotero-sync.ts:674-680) | it waits up to exactly 60 s | Now and then an error, though the sync stops | rare |
| 27 | The interface's own give-ups after exactly 60 s (Find, Zotero settings, Search sources, Your library, a held file) | they race with the Mac's limit | At worst the other sentence | minor |

Not standing: approval and consent documents (long only behind row 4); the reads that go through every record (the interface itself gives a first read up after 20 s, `packages/ui/src/api/firstRead.ts:9`); citing and exports (bounded, or no caller); the Zotero key check (bounded at 30 s).

True of all rows: the service counts requests in flight by their connection (`apps/library-service/src/server.ts:288-291, 391-392`), so after a cut the count falls while the work goes on. A file the Mac must first fetch from the cloud, and the Mac's own question about access to a folder, keep a request silent as well.

## 3. The smallest repair that covers all of them

### 3.1 The ways compared

| Way | How a refusal with its status travels | What must change | Verdict |
|---|---|---|---|
| A. The head at once and a blank every 20 s, for every answer (the task's a, as it stands) | It cannot: the status goes out before the outcome is known. In the check's run a late refusal arrived as HTTP 200 and counted as success | Every reader, and every fast answer | No |
| B. The same, but only for a reader that asks for it, and only once an answer is late: "the late form" | Inside the answer: `{"status":423,"body":{…}}`, under a content type of its own. [V] 423 and 500 carry the same body as the plain form; 201, 202 and 204 are kept | The service in one place, the interface in one function. [V] A fast answer, and every reader that does not ask, get byte for byte what they get today | **First choice** |
| C. An answer at once with a number, the result by `/events` or by asking again (the task's b) | The true status, in a later short request | Each place: a list of running work, an event, the screen, tests, mostly new words; more than 20 routes | Right for work that deserves progress and a stop; not the smallest |
| D. A longer limit set by the shell (the task's c) | unchanged | There is no public setting | No |
| E. A longer limit set by the page: `XMLHttpRequest` with a limit of its own | The true status; nothing on the wire changes | The interface's `send` only, about 50 lines; the streams need their own repair all the same | Second choice; measured in proof 1 |

- **A, the readers.** The extension judges by the status and forgets its token on a 401 (`apps/browser-extension/src/api.ts:129-141, 153`; server.ts:348-350). 83 test files of the service ask through `inject` and read `statusCode` (495 lines). So the status must stay where it is for everyone who does not ask.
- **C, in the middle.** One central form exists and follows the move's (R379; libraries.ts:508-512): the asker sends a number of its own, the service keeps the outcome under it, the interface asks again after a cut. It works whatever the Mac does. It needs a store of outcomes with a time to forget, and every wait is still cut once a minute. Kept in reserve in case no sign of life counts on the Mac.
- **D, the evidence.** `WKWebViewConfiguration` has no such setting; wry 0.57.2 sets none ([R] its `src/wkwebview/mod.rs`: the word "timeout" occurs only in an unrelated wait); the shell's window is built without one (`apps/desktop/src-tauri/src/lib.rs:180-187`). The one switch is WebKit's private function `WKURLRequestSetDefaultTimeoutInterval` (WebKit `WKURLRequest.h:47`; handed to each new page process, `WebProcessPool.cpp:1091`) [R]: private, so it may vanish with any update. Sending every request through the shell instead would move the token and all traffic into Rust: far larger.
- **E, the evidence.** WebKit gives a request made this way no network limit ([R] WebKit `XMLHttpRequest.cpp:636-642`, and WebKit's own test `timeout-greater-than-default-network-timeout.html`). [V] the shape of such a `send` against a stand-in: answers, refusals, 204, a broken answer and a cancel come out as with `fetch`. Against it: every plain request on every system changes its carrier, no test on Linux can hold it, and it rests on an inner rule of one engine where B rests on Apple's written rule.

### 3.2 The piece (B)

```
POST /projects/p1/backups          Accept: application/json, application/x-ao-late+json
 0 to 20 s   nothing; an answer ready by now goes out exactly as today
 20 s        HTTP/1.1 200 OK   content-type: application/x-ao-late+json   and one blank
 40 s, 60 s  one blank each
 done        {"status":200,"body":{"backup":{…}}}     or     {"status":423,"body":{"error":{…}}}
```

- **Service**: a new file `apps/library-service/src/late-answers.ts` (about 90 lines), added once in `server.ts` between line 414 and the first route (417), as a hook that wraps every route's handler. It touches only a request whose Accept names the late type (as `GET /libraries/integrity` already chooses its form, libraries.ts:564). At 20 s it takes the answer over: 200, the late type, `no-store`, `nosniff`, the CORS header the request hook set (server.ts:320), one blank; then a blank every 20 s; at the end the status and the body the plain form would have had.
- **Service, three things the wrap must get right.** (1) A failure goes through the same function as the error handler, so `server.ts:395-413` becomes one function used by both (paths scrubbed, 5xx logged, warnings told). (2) An answer the handler has begun itself (a stream, an early `send`) is left alone. [V] `late-wrap3.mjs`: without that guard a stream route asked with the late type ends the whole service with an error; with it stream and service are untouched. (3) The body is the same text as today: no route has a response schema, there is no send hook for all routes, and the only header a handler adds to a JSON answer is `Cache-Control: no-store`, which the late form carries [R].
- **Service, for tests**: the seam `lateBeatMs` beside `inFlightWaitMs` (server.ts:76), and a test-only switch `AO_TEST_LATE_BEAT_MS` beside `AO_TEST_FREE_BYTES` (`apps/library-service/src/main.ts:39-45`).
- **Interface**: `packages/ui/src/api/client.ts:320-342`, `send` only, about 25 lines. Accept becomes `application/json, application/x-ao-late+json` (still a header a browser sends without asking leave, so the preflight at server.ts:328-331 stays [I]). An answer of the late type is unwrapped: a status of 400 or more becomes the same error as today (181-193), 204 nothing, else the body. A late answer that breaks off says the existing "The library service's answer was cut off before it finished." (175) and keeps status 0, so screens that check after a lost answer still do.
- **Streams**: libraries.ts:67-79. Send the head at once (`flushHeaders`) and, in `ndjson()`, an empty line every 20 s until the answer closes; about 12 lines. [V] Without the flush no byte leaves before the first line; with the flush alone the reader with the Mac's rule still gives up; with both it gets the answer. The interface's reader already skips empty lines (client.ts:410) [R]. `/events` has its sign of life every 25 s (libraries.ts:721).
- **Unchanged**: everything answered within 20 s; the extension (`accept: application/json`, api.ts:108; its own waits are FR-986); the service's tests ([V] `inject` without the Accept value: status and body as before); the interface's tests (their stand-in answers plainly, and the plain path stays); the launch check's probe (probe.js:32-41, no Accept); files and pictures (`bytes`, `byteRange`). The command line makes no HTTP request (`apps/cli/src` uses the library directly) and the shell sends none to the service [R].
- **[V]** A reader that gives up after 600 ms of silence loses an answer that comes after 2 s in the plain form and gets it in the late form (first byte after 203 ms).
- **Limits.** A sign of life needs the service's one thread: [V] while the thread is held, none is sent. With a beat of 20 s the thread may be held for 40 s in one stretch; I know of no longer one [I]. Whether a single byte starts the Mac's limit again is Apple's written rule, seen by nobody: that is proof 1.

### 3.3 What single places still need

To arrive, none of the 27 rows needs anything of its own: rows 1 to 9, 11 to 15, 17 to 21 and 23 to 26 go through `send`; 10, 16 and 22 through the stream helper; in 27 the race with the Mac ends and the interface's own limits stay. Around it:

- Tests that pin the Accept value change with it: `packages/ui/src/api/governance.test.ts:39, 93, 124, 187`.
- Comments that promise "no limit" become true: Capture.tsx:1068, MissingFiles.tsx:74, firstRead.ts:4.
- Not cured by the piece, because not caused by the Mac: work that goes on after its asker has gone and a second press that repeats it (section 4; tasks 7 to 9); long waits without a word (task 11); row 16's 30 minutes (task 10).

## 4. Leaving, locking, closing, pressing again

With the piece in place, a connection that closes before its answer means that the asker has really gone, no longer that the Mac lost patience. Two small helpers in the service use that, both [V] in `late-wrap2.mjs`: a signal "the asker has gone", handed to every handler by the same wrap, and `joined(key, work)`: whoever asks for the same thing while it runs gets the same result.

1. **Goes away.** Most screens do not end their request when they are left (Library.tsx:915-916, ImportWizard.tsx:257, GovernanceSettings.tsx:972): it lives on in the window and its answer is dropped. Truly gone is "Cancel" at the estimate (Capture.tsx:1023, 1060, 1088), a closed or reloaded window, the quit. Then:
   - Work that only reads (the estimate's listing, the scan, the move's plan) is **stopped** once all its askers have gone, as the check of missing files and the search for a library already are (libraries.ts:567, 205). That frees the platform's lane and the helper's place. [V] stopped at step 3 of 8.
   - Work that changes something (attach, backup, undo, bulk edit, deletions, destroying, relink, delete old copy, unlock, open, rebuild, update, merge) is **never stopped** by a leaving asker. It runs to its end and stays counted as a change in flight until then, so that a move and the quit wait for it; today the count ends with the connection. [V] counted until done. The stops a person asks for stay ("Stop attaching", sources.ts:503-511; "Stop waiting").
2. **Locks the project.** The rule stays: nothing of a locked project is answered (423; [V] it arrives in the late form too). The scan already ends at the lock (`packages/library/src/import/bulk/run.ts:3385`). The estimate's listing does not: it is given only the library's closing signal (`apps/library-service/src/downloads.ts:238-242`) and runs to its end before the 423. It should be given the project's lock stop as well (`repo.lockStopOf`, as page-text.ts:38 does).
3. **Closes the library or quits.** Reading work stops at once (the closing signal exists). A change in its turn is finished, never cut in half (server.ts:466-479; already so). A request still open when the service ends breaks off, and the page says the existing "…was cut off before it finished."
4. **Presses again.** With the piece the button stays busy until the answer, so a second press comes only from a screen that was left and opened again, or from a second window. Then, never twice:

| Place | Today | Rule |
|---|---|---|
| Estimate (row 1) | A second press drops the first request (Capture.tsx:1060), but its listing runs on and the new one queues behind it | The first listing stops (rule 1); then one listing |
| Scan (2) | A second whole scan beside the first | Joined by project and source; stopped when all askers have gone (`dryRun` gets one more stop beside the lock's, run.ts:3385-3392) |
| Backup (9), rebuild (12), tools update (23) | Done a second time after the first | Joined, by project or by library |
| Bulk edit (6) | All edits made again | Joined when entries and edit are the same |
| Unlock (19) | Waits its turn (projects.ts:79-110), then a second audit entry and a second loading | When the project is already open at its turn: answered at once |
| Open, reconnect (7) | The second replaces the first (state.ts:1301-1320, FR-798) | The same folder joins; another folder replaces as now. That changes a ruling: for the coordinator |
| Attach (3), undo (8), destroy (14), deletions (11), delete old copy (17), watched file (18), look up again (21), resume (20) | Already refused, or answered "already there" | Stay |

## 5. Proof on GitHub's Mac, without the owner; and what Linux can hold

**What is there** [R].
- `.github/workflows/desktop-macos.yml` builds the app on `macos-15` and runs `apps/desktop/scripts/launch-check.mjs` on the debug app (lines 286-289, a limit of 20 minutes). It starts by a change of `apps/desktop/mac-build-request.json` on a working branch, by a version tag, or by hand (lines 14-22, 42-58). The first run took 15 minutes, billed about tenfold (`docs/handoff/LEDGER.md:618`).
- The launch check puts a small probe into the app's real window, under its real content policy (`apps/desktop/src-tauri/src/probe.js`; added only in a debug build in test mode, `lib.rs:188-193`); the probe reports through the window's title. This is better than "a window of the same kind": it is the app's own window, with its origin, its policy and its permission for loopback (`tauri.conf.json`: `connect-src http://127.0.0.1:*`; `Info.plist`: local networking).
- The launch check already runs a small server of its own (`startReportServer`, launch-check.mjs:1087-1129), and a step that only reports and can never turn the run red has a model (the held-copy probe, workflow lines 313-319, 348).
- `apps/desktop/e2e` offers nothing for a Mac: it drives the Linux app through WebDriver, with the app not in test mode (`apps/desktop/e2e/desktop.ts:1-15`), and Tauri has no such driver for the Mac's web view. So on a Mac the window is reached through the probe alone. The same launch check runs on Linux in CI (`.github/workflows/ci.yml:283`).

**Proof 1: the facts, no product code.** The launch check starts a late stand-in server and gives its address to one scenario (where its environment is made, launch-check.mjs:1348-1354; `probe.rs:19-25` puts it into the probe's configuration). The probe asks it in the ways below, all at once, and reports them in a line of their own, awaited for 150 s in that scenario only; the standard probe and its limits (probe.js:44, launch-check.mjs:1165) stay. Each answer is due after 70 s:

| Asked how | Expected on macOS 15 | Says |
|---|---|---|
| a. plain `fetch`: silence, then the answer | fails near 60 s | the fault is real on this system |
| b. the head at once, then silence | the body breaks off near 60 s | a head alone only moves the wall |
| c. the late form: head and a blank at 20 s, a blank every 20 s | answers at 70 s | B works |
| c2. as c, each sign of life 1,024 blanks | answers at 70 s | if only c2 answers, the sign of life must be that long |
| d. a line stream: the head at once, an empty line every 20 s | answers | the three streams |
| e. `XMLHttpRequest` with a limit of one hour, a plain late answer | answers | E works |
| f. "102 Processing" every 20 s before the head | unknown | for knowledge only: nobody documents it |
| g. the real service's event stream, held open for 70 s | two signs of life, no cut | small pieces count, on the real service |

One line `late-answers: …` goes into the run's summary, beside the macOS version (workflow line 130) and the version of the system's WebKit (from the framework's own Info.plist). On Linux the same step runs with a tenth of the times and every way answers (the Linux web view has no such limit [I]): that holds only that probe and stand-in work. What follows from the Mac's line:
- a is not cut: the fault does not exist on that system. Record it; build only the streams' flush and section 4.
- c answers: build B. Only c2 answers: build B with a long sign of life (the Mac's system is known to hold small first pieces back while it guesses a type [I]).
- c and c2 fail, e answers: build E. All fail: build C in its central form.

**Proof 2: end to end with the real service, once B is built [I, not run].** In a scenario of its own the launch check stops the media worker for 70 s (SIGSTOP to its process, which the check already finds, launch-check.mjs:1168-1169; SIGCONT after). `GET /tools/versions` waits on the worker with no limit of its own (capture.ts:340-343; the worker client asks with Node's `fetch`, `packages/library/src/worker-client.ts:1273-1286`, which waits five minutes for a head [I]). The probe asks it twice: plainly (lost near 60 s on macOS 15) and with the late Accept (status 200 inside, at 70 s). Nothing is added to the service for the test: the shell does not hand `NODE_ENV` to the service, so no test-only switch works inside the app. Then the line becomes a gate.

**macOS 26.** The runner label `macos-26` exists (GitHub's changelog, 26 February 2026). One more entry in `apps/desktop/scripts/mac-targets.mjs:31` for one run would show whether the limit is gone there, at the price of a second build. Cheaper [I, not tried]: a bare window of the same kind from a short Swift script with the same stand-in server, a few minutes per system; unsure whether such a script may call a loopback address without the app's Info.plist. Worth either only if the owner's Mac runs macOS 26.

**What Linux can hold.** Not the Mac's rule: neither Chromium nor the Linux web view has it. Everything on our side of it:
1. In the service's tests, a reader on a raw socket that gives up after N ms without a byte, as in my program: no request that asked is ever silent longer than the beat; the late and the plain form say the same for 200, 201, 202, 204, a refusal and a crash; requests that did not ask, and fast ones, are unchanged; a stream route asked with the late type is left alone and the service stays up. A slow route needs no new product code: the `openLibrary` seam (server.ts:72).
2. A guard that every registered route went through the wrap, and that only `late-answers.ts` and the stream helper begin an answer by hand.
3. In the interface's tests: the unwrapping in `send`, and that the line reader skips empty lines.
4. In the standing end-to-end run, the service started for the WebKit project gets a beat of 50 ms (`e2e/playwright.config.ts:26-28`, `e2e/fixtures.ts:459-466`, already in test mode): every answer slower than that travels in the late form through the real interface, in the engine nearest the Mac's, while Chromium keeps the plain form. No second run.

## 6. Tasks, tests first

Tasks 1 to 10 and 12 need no new word on a screen. 1 to 4 can start today, beside each other. Sizes are lines of code [I].

| # | Task | Files | Size | New words |
|---|---|---|---|---|
| 1 | Proof 1 on the Mac, report only: first the tests of the stand-in server and of reading its report line, then the server, the probe's step, the summary line. Started by raising `request` in `apps/desktop/mac-build-request.json` | `apps/desktop/scripts/launch-check.mjs` (70-82, 1087-1129, 1348-1354), `launch-check.test.mjs`, `apps/desktop/src-tauri/src/probe.js`, `probe.rs`, `.github/workflows/desktop-macos.yml` (130, 334-349) | 200, of them 120 tests; one Mac run | no |
| 2 | The late form in the service: first the contract tests (section 5, Linux 1 and 2), then the wrap, the one failure function, the seam, the test-only switch | new `apps/library-service/src/late-answers.ts` and `late-answers.test.ts`; `server.ts` (76, 395-417); `main.ts` (39-45, 77-82); one constant for the type in `packages/shared/src/api/` | 110, and 200 of tests | no |
| 3 | The interface reads the late form: tests first (200, 201, 204, refusal, crash, broken off, cancelled, plain unchanged) | `packages/ui/src/api/client.ts:320-342`, `client.test.ts`, `governance.test.ts:39, 93, 124, 187` | 25, and 120 of tests | no |
| 4 | Streams: the head at once, an empty line every 20 s; tests with the same reader | `apps/library-service/src/routes/libraries.ts:67-79`, a test beside `integrity-progress.test.ts`, `packages/ui/src/api/ndjson.test.ts` | 12, and 80 of tests | no |
| 5 | The Linux guard: the short beat for the WebKit project of the end-to-end run | `e2e/fixtures.ts:459-466` and its callers | 15 | no |
| 6 | Proof 2 and the gate; after 1 to 4 | `launch-check.mjs`, `probe.js`, the Mac workflow | 80; one Mac run | no |
| 7 | Count work by the work, and hand "the asker has gone" to every handler. Test: a move waits for a change whose asker has gone. A request refused before its handler is still counted off by its connection | `late-answers.ts`, `server.ts:263-271, 288-291, 391-392` | 15, and 60 of tests | no |
| 8 | The estimate's listing stops when its asker has gone or the project is locked | `routes/downloads.ts:53-84`, `apps/library-service/src/downloads.ts:238-242`, `downloads-routes.test.ts` | 25, and 80 of tests | no |
| 9 | `joined()` and its places, each with its test: scan, backup, rebuild, tools update, bulk edit; unlock answered at once when already open. Open and reconnect only after a ruling | `routes/import.ts:89-100`, `packages/library/src/import/bulk/run.ts:3375-3392`, `routes/projects.ts:79-110, 223-233`, `routes/libraries.ts:682-695`, `routes/capture.ts:345-348`, `routes/review.ts:267-276` | 25 for the helper; 3 to 15 a place, 40 of tests each | no |
| 10 | Row 16: the move screen goes on asking as long as the service says a move is running, instead of ending after 900 questions | `packages/ui/src/screens/MoveLibrary.tsx:41, 130` | 10, and 40 of tests | no |
| 11 | Words, for the owner: the two sentences of section 7 | the screens named there | after the answer | **yes** |
| 12 | The records: FR-1071 with the 27 rows and this plan; one ruling for the late form, the beat of 20 s, and stop or join | `docs/review/final-review/final-review-list.md:1915`, `docs/handoff/LEDGER.md` | small | no |

Order: 1 runs on the Mac while 2, 3 and 4 are built; its result decides whether they are joined as built (c), with a long sign of life (c2), or replaced (e, or nothing). 5 needs 2 and 3; 6 needs 1 to 4; 7 to 9 need 2. Later, as work of its own and with new words: the estimate, the scan and the attach as jobs with progress and a stop (way C).

## 7. New sentences, and what is not known

Tasks 1 to 10 show no new sentence. One existing sentence is shown in one more place: "The library service's answer was cut off before it finished." (client.ts:175), for a late answer that breaks off.

For task 11, to be approved by the owner:
- **NEW:** "Still working. This can take a few minutes." After 20 s, beside an act that has no word of its own while it waits: unlock, the bulk edit, deleting a tag or collection, opening and reconnecting a library.
- **NEW:** "The app could not confirm whether this was done. Check before trying again." After an answer that was really lost, in place of "The import was not undone." (StepReport.tsx:500), "The library service did not answer. Nothing was changed." (WatchOrigin.tsx:47) and "…the project was not created, so nothing was changed. You can create it again." (NewProject.tsx:351). It follows the existing "The app could not confirm whether the page was saved. Check the library before trying again." (`packages/ui/src/components/PageCaptureOutcome.tsx:13`).

Not known:
- Whether the limit shows on GitHub's macOS 15 machine, and whether a single byte starts it again. Proof 1 is for both.
- Whether a Safari update on macOS 15 changes the engine of the app's window (the check left it open); the WebKit version in the summary line answers it for the runner.
- Whether the service bears a media worker that stands still for 70 s (proof 2): I found no watch on the worker's health, and did not run it.
- Every size in section 2. None was measured on a Mac.

Found on the way by the searches and the check, not part of this repair, each for an entry of its own: the bulk edit reads the whole review file once for every chosen entry, all at the same time (`packages/library/src/import/bulk/review.ts:95-101, 226`); the attach route has no guard for files that are only in the cloud (sources.ts:486, against `packages/library/src/import/watch.ts:1983-1984`).
