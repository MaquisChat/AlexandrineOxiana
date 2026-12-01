# Waiting on a drive is said, and can be stopped (FR-783): design and plan

Code read: worktree `.claude/worktrees/reader-main`, branch `claude/pdf-reader-highlights`, commit ed9d4b6 (build request 19). All line numbers are of that commit. Found by reading only; nothing was run.

Paths below are short: `lib/` = `packages/library/src/`, `svc/` = `apps/library-service/src/`, `ui/` = `packages/ui/src/`, `shared/` = `packages/shared/src/`.

## 1. The facts

### A. What waits behind a stuck copy today, and what each screen shows

A copy inside a change holds the library-wide write queue (`RepoCore.serial`, lib/repo/state.ts:305; one turn at a time, :334-370). Nobody asked for a stop, so no limit runs (lib/fs/source-stop.ts:95-128: the stall timer is armed only on abort, :114-115).

| Who | Waits? (file:line) | Time limit on the screen's request | What the screen shows meanwhile |
|---|---|---|---|
| A save in the same project | yes: `runMutation` → `core.serial` (lib/repo/mutate.ts:488-496) | none: acts have no limit (ui/api/firstRead.ts:1-4) | its own busy state, for as long as the wait lasts. No false sentence. |
| A save in another project | yes: the same queue (state.ts:305) | none | the same |
| A lock (encrypted, key in memory) | the route does not wait (svc/routes/projects.ts:181). The key is wiped after the stuck copy is given up: ≤ 30 s after the lock (lib/repo/projects.ts:578-583, R715) | — | locked at once (R386 b) |
| A lock (not encrypted) | arms nothing (projects.ts:576-578, R717); nothing to wipe | — | locked at once |
| An unlock | the key enters the ring at once (projects.ts:263-276). Its audit line then waits for the queue (projects.ts:283), and the route awaits it (svc/routes/projects.ts:157) | none (ui/api/library.ts:412) | "Unlocking…" until the copy ends. The project is in fact unlocked meanwhile. |
| A capture's store, a Zotero sync's write | yes: `runMutation` | acts: none | their own progress (screens not checked line by line) |
| A watched folder's import | yes: attach → `runMutation` | — (background) | the watch's status does not change |
| Bulk Import, the next item | yes | — (events) | the run's progress stops at that item |
| The backup | yes: its snapshot is taken in a queue turn (lib/export/backup.ts:843-844 → `withProjectQueue`, lib/repo/repo.ts:1524-1527) | — (background) | nothing |
| Reads | almost all do not wait. Two do: the interrupted-changes list (`pendingWrites`, lib/repo/pending-writes.ts:179-181; svc/routes/libraries.ts:535) and the destruction certificates (`listDestructions` → `auditEventsMentioning`, lib/retention.ts:503, :629; lib/repo/repo.ts:1622) | neither uses `readWithin` (ui/components/PendingWritesDialog.tsx:324; ui/screens/GovernanceSettings.tsx:1405) | "Reading…" for as long as the wait lasts. "The library service did not answer in time." is NOT shown, so nothing false is said. |
| The event stream | does not wait. `GET /events` awaits `projectWarnings` (svc/routes/libraries.ts:648), which reads files only (lib/repo/repo.ts:1266-1293) | 20 s to open (ui/api/client.ts:122) | opens normally |

So nothing false is said today: no request that waits on the queue runs into "did not answer in time". The fault is silence: nothing says why saving does not end.

### B. What the engine can know without a stop

- **The engine does NOT know when a source last answered.**
  - `stallWatch.progress()` re-arms only a timer that is already running (source-stop.ts:117-119). Before a stop there is no timer and no timestamp.
  - The copy calls `progress()` for every chunk read (lib/fs/atomic.ts:264) and after every write of its own (:292).
  - The hash inside a change calls it per chunk (atomic.ts:355).
  - `stallable` (the noFollow open, atomic.ts:230; the linked file's stat, lib/import/bulk/run.ts:2727) has no progress at all. Its silence counts from the start of the read.
- **Every read of a source inside a change** goes through `stallWatch`:
  - directly, from the copy (atomic.ts:253) and the hash (atomic.ts:346);
  - or through `stallable` (source-stop.ts:204).
  - Each gets the change's stop from `Tx.sourceStop()` (lib/repo/mutate.ts:229-232, :293; lib/repo/sources.ts:617, :961; lib/import/bulk/run.ts:2604-2605).
  - Inside a turn that stop always exists, because the turn's own stop is always given (state.ts:250-253, :344).
- **Every way out disposes the watch:**
  - success (atomic.ts:298);
  - any failure (atomic.ts:305);
  - the hash's `finally` (atomic.ts:367-369);
  - `stallable` on settle (source-stop.ts:214, :220);
  - the give-up (`fire`, source-stop.ts:101-107).
- **Reads before a change** (`abandonable`: realpath, stat, sniff, hash, metadata, sidecars; lib/import/attach.ts:447-500) hold only their project's store turn (lib/import/project-queue.ts:29-50) and their caller, NOT the write queue (R715 B). They show no sign of life:
  - stat, realpath and the extractors report nothing;
  - the pre-change hash streams, but nothing watches it;
  - exiftool runs in its own process with its own 30 s limit per task (lib/extract/exif.ts:19).
  - They are therefore not the subject of the notice. Their stops are the drop's Cancel (E), Bulk Import's Cancel and the watch's Stop.
- **The smallest addition** (T1):
  - `stallWatch` always keeps the time of the last answer.
  - When the read runs inside a change, it reports to that change's turn through an AsyncLocalStorage set by `runMutation`, the one place that knows the project.
  - A single lazy timer per read checks the silence every `SOURCE_STALL_MS`: when it fires, it compares the time now with the last answer and re-arms for the remainder. So a chunk costs one assignment, not a timer.
  - The turn's record is cleared by the watch's `dispose`/`fire` and, as a backstop, when the turn ends (state.ts:352-355).

### C. How the interface can learn it

| Channel | Carries today | How often | Who listens |
|---|---|---|---|
| `GET /events` (SSE, svc/routes/libraries.ts:646-662) | `library.state` first (:651), then every published event (svc/events.ts:6: library.state, job/import/capture/find progress, watch.status, zotero.sync, background.progress); keep-alive every 25 s (:654) | push | each screen opens its OWN stream: ui/screens/Library.tsx:374, ui/components/WorkLines.tsx:371, WatchedFolders.tsx:430, Capture.tsx:704, ZoteroSync.tsx:370, FindAcquire.tsx:601, import/StepRun.tsx:106, routes/governance.tsx:91, routes/reader.tsx:314, reader/readerHandoff.ts:111 |
| `library.state` (svc/state.ts:1980-2011) | mode, integrity, project warnings, notices | on `publishState` (state.ts:2122-2137), which re-reads every project's warnings first | same streams |
| Polling routes | none library-wide | — | — |
| The shell's own channel | the service connection only (ui/serviceConnection.ts) | — | — |

- **No stream is opened at the App level** (ui/App.tsx:95-104).
- **These screens open none:** About, Appearance, Your library, Search sources, Tools, Extension pairing and Transcript.

**Choice:**
- The service publishes a new event `source.wait` when a wait begins, changes (`stopping`) or ends.
- The same view is put into `library.state` as `sourceWait`, so a stream opened mid-wait learns it from its first frame (libraries.ts:651).
- One new App-level listener shows it.
- Cost when nothing waits: one more long-lived connection per window, plus its 25 s keep-alive. There is no polling, and no event is sent until a read has been silent for 30 s.
- See ruling 3: browsers limit HTTP/1.1 connections per host (6 in Chromium; the WebKit figure is not verified here), and the library screen already holds at least two streams (Library.tsx:374 and :583; WorkLines.tsx:371 is fed by the page in this case, `events={feed.events}`, Library.tsx:1106).

### D. Where a library-wide notice can live

- **There is none today.**
  - `StatusBanner` (ui/components/StatusBanner.tsx:332-380) is shown only by the library screen (Library.tsx:877) and the chooser's notices (screens/LibraryChooser.tsx:13).
  - The closing window is a separate static page (ui/closing/closing.ts).
- **What to copy:** `StatusBanner`'s pattern:
  - `role="status"` (a polite live region; StatusBanner.tsx:347);
  - buttons inside it with accessible names (:371-376);
  - the warn tone `ao-banner ao-banner--warn` from theme tokens (`--warn-soft`, `--warn-line`, `--warn-ink`; ui/components/library.css:77-90).
- **Where:** the App renders every screen through `routeFor` (App.tsx:78-87), which already reads the current project from the address (`projectInQuery`, ui/navigation.tsx:81; App.tsx:83). That is the one place the notice can sit for every screen.

### E. The drop

**What shows today**
- `DropZone` is disabled with "Attaching…" while the call runs (Library.tsx:1108; ui/components/DropZone.tsx:149).
- There is no per-file progress and no Cancel.
- The request is `POST /projects/:id/attach {paths}` (ui/api/library.ts:443-444), with no signal (Library.tsx:731-743).

**The service side**
- The service builds the attach with `closing` only (svc/routes/sources.ts:353). It passes **no `stop`**, and nothing listens for the request closing (:346-361).
- `AttachOpts.stop` (lib/import/attach.ts:105-114) is used today only by watched folders.

**What a stop does in attach**
- It lets go AT ONCE of a file waiting for its store turn (attach.ts:523-541) and of a read before the change (attach.ts:447-500).
- A copy inside the change is given up under the stall rule: the stop reaches it through `withSourceStop(storeStop…)` (attach.ts:326, :390).
- The outcomes (attach.ts:548-573):
  - the caller's stop → `{ outcome: "cancelled" }` with no reason;
  - a copy given up → failed, "The folder did not answer. Try again when it is reachable." (`FOLDER_NOT_ANSWERING_TEXT`, shared/api/sources.ts:153).

**What the page shows for an outcome**
- Every `cancelled` is shown with `ATTACH_CLOSED_TEXT`, "The library was closed or went offline before … was attached…" (Library.tsx:1113-1119; shared/api/sources.ts:143-146). That would be FALSE for a cancel by the person.
- A failed file with a reason shows "name — Not added: <reason>" (Library.tsx:1122, :1133-1137).

**The words of other stops**
- Bulk Import: "Cancel import" (ui/screens/import/StepRun.tsx:200-202).
- Watched folders: "Stop watching" / "Stopping…" (WatchedFolders.tsx:1239).
- The missing-files check: "Stop", then "The check was stopped. Nothing was changed." (MissingFiles.tsx:132, :153).
- Capture has no button of its own named "Stop" that I found.

### F. Bulk Import and watched folders

Both copy inside changes, so both hold the queue and both get the notice. What "Stop waiting" does to each:

- **Watched folder:**
  - Attach answers failed with the folder sentence (attach.ts:571, because the step is "copy").
  - The watch puts the file back, adopts the outstanding read and shows "This folder is not answering ({provider} may be offline or signed out). Watching goes on when it does." (lib/import/watch.ts:2058-2070, :216).
  - The watch goes on, and the file comes in once its folder answers.
  - This is NOT the same as "Stop watching".
- **Bulk Import:**
  - Today an unknown stop reason becomes `abandonReason(err)` (run.ts:1293-1297). A new reason would then not be in the group's list of batch conditions (run.ts:2096-2103), and the group would be retried item by item: every item would re-read the same stuck folder.
  - So the person's stop must map to `SourceFolderNotAnsweringError`, as another project's lock already does (run.ts:1295).
  - The batch then stops, resumable, with R715's sentence: "The import stopped because a folder it imports from did not answer; wait until that folder can be reached, then resume the batch to continue." (run.ts:333-338).
  - The next file of the same folder would be refused anyway, because the folder is outstanding (run.ts:1366).
  - This is closer to a pause than to "Cancel import": R721's group in hand is not stored, because its copy was the one given up.
- **Decided:** "Stop waiting" ends only the change in hand. What follows is each caller's existing path; no new behaviour is added to either.

### G. What cannot be promised (for the owner's page)

- **Whether a real stalled share stalls in `read`** (seen as silence in the copy) or earlier in `open`/`stat`. A soft-mounted SMB share may itself fail the read after the system's own time limit, and then the change fails by itself.
- **How a cloud folder's file that is not yet on the Mac delivers its bytes** (iCloud Drive, Dropbox, OneDrive): progressively, or all at once after a silent download. If all at once, any such file that takes more than 30 s to arrive shows the notice. It is true but alarming, which is why the sentence says "may still be arriving".
- **That WebKit's connection limit leaves room** for one more stream on the busiest screen.
- **How VoiceOver in WebKit announces** a status region that appears while the person works elsewhere.
- **What a given-up read leaves.** It still holds one of the service's 16 file threads until the drive answers (R715 C). Stopping the wait frees the queue, not the thread.

## 2. The design

### What the person sees

**1. A file has been silent for 30 seconds inside a change** (any project; drop, watched folder, Bulk Import or consent form). A notice appears at the top of EVERY screen, above "Back to library". It is a status region, so focus is not moved. Its words:

- **N1**, on any screen that is not of that project:
  > A file being brought into “{project}” has not answered for more than 30 seconds. Changes in every project wait until it answers or you stop waiting for it. A file on a network or cloud drive may still be arriving.
- **N2**, on that project's own screens (the address names it, `?project=`) when its folder may be shown:
  > A file from the folder “{folder}” being brought into “{project}” has not answered for more than 30 seconds. Changes in every project wait until it answers or you stop waiting for it. A file on a network or cloud drive may still be arriving.
- `{project}` and `{folder}` are the person's own text (`UserText`).
- `{folder}` is the last name of the file's folder only: never the path, never the file's name.
- **The button** reads "Stop waiting". Its accessible name is "Stop waiting for the file being brought into {project}".

**2. Pressed.**
- One request is sent; a double click sends one. The button reads "Stopping…" and is disabled.
- The same appears, with no request, when the service says the change is already asked to end (a lock with a key, the library closing).
- **How long the person then waits:**
  - **Today's rule** (source-stop.ts:108-115): the stall limit starts when the stop is asked, so the file is let go another **30 s** later, however long it was silent before.
  - **Recommended (ruling 1):** the limit counts from the file's last answer. The notice shows only after 30 s of silence, so a press lets the file go **at once**, followed by the take-back on the library's own disk (R715 D).
  - Under today's rule the notice adds: "Stopping can take up to 30 seconds."

**3. After the file is let go.** The notice goes away. In the window that pressed, it is replaced by:
- **N3:** "Waiting was stopped and the file was let go. Nothing of it was saved."
- N3 stays until the person leaves the screen. Then each caller says its own existing sentence:

| Brought in by | What its own screen then says (existing words) |
|---|---|
| Drag-and-drop | "{name} — Not added: The folder did not answer. Try again when it is reachable." (attach.ts:571; Library.tsx:1133-1137) |
| Watched folder | "This folder is not answering ({provider} may be offline or signed out). Watching goes on when it does." (watch.ts:216, :2068); the file comes in later |
| Bulk Import | "The import stopped because a folder it imports from did not answer; wait until that folder can be reached, then resume the batch to continue." (run.ts:333-338; resumable) |
| Consent form | 503 "The folder did not answer. Try again when it is reachable." (lib/consent-docs.ts:84; svc/errors.ts) |

**4. The file answers by itself.** The notice goes, with no sentence. If it falls silent again for 30 s, a new notice appears.

**5. A lock or the library's close.**
- A lock with a key arms the stop anyway (R715), and the notice shows "Stopping…".
- A lock of a project that is not encrypted arms nothing (R717), and the notice stays, which is true.
- The library's close clears the notice with the session.
- A lost event stream clears it too; a reopened stream brings it back from `library.state` if the wait still lasts.

**6. A drop.**
- **The button:** beside "Attaching…" a "Stop attaching" button. Pressed, it reads "Stopping…".
- **How fast it acts:**
  - a file waiting for its turn, or being read before its change, is let go at once;
  - a copy in progress follows the rule in 2: an answering copy finishes, a silent one is let go.
- **What the person reads:** the attach answers as usual, file by file.
  - Files let go by the stop read **N4:** "{name} — Not added: attaching was stopped."
  - Files already added read as before.
- Leaving the screen does NOT stop the attach (as today).

### What each part gains

**Engine (T1)**
- **It knows the file:** it knows which change is waiting on which file, from when, in which project.
- **Stopping the wait:** `stopSourceWait(id)` asks that turn to end by the lock's own mechanism (`askRunningTurnToEnd`, state.ts:259-262), with a new reason `SourceWaitStoppedError`. That reason maps:
  - in attach, to the folder sentence (always "copy"/"open" inside a change);
  - in Bulk Import, to `SourceFolderNotAnsweringError`;
  - in the consent form, to the folder sentence (already: consent-docs.ts:84).
- **The rule for giving up is unchanged:** a stop AND 30 s of silence. Only where the 30 s are counted from is ruling 1.

**Service (T2)**
- `source.wait` events and `library.state.sourceWait`.
- `POST /libraries/source-wait/stop`.
- An attach that can be stopped by id.
- The path stays in the service. Only the folder's last name goes to the screen, and only while the wait lasts. It is never written to a log.

**Interface**
- T3: one App-level notice.
- T4: the drop's "Stop attaching" and its sentence.

### Memory, logs and encrypted projects

- **What is kept:** the engine's record holds the full path only while the read is silent. It is dropped at the answer, the give-up, the end of the read and the end of the turn. The copy itself keeps `src` until it ends, as today.
- **What crosses to the screen:** the service passes only `basename(dirname(path))`.
- **Never logged:** neither the event nor the route writes a log line with the path or the folder.
- **Which project is named:** the notice names the project by the name the project list and the library's banners already show for every project, locked ones included (svc/state.ts:1983, :2072). So naming it on another project's screen shows nothing new.
- **When the folder is omitted:**
  - Not on another project's screens: that is the UI's rule.
  - Not in the event at all while the project is encrypted and locked, or a lock of it is pending.
  - Not when the file lies inside the library's own folder (a capture's or Zotero's own copy: its folder name would mean nothing).

### Not built

- **No notice for reads before a change.** They do not hold other projects' saving (B), and their callers already have their own stops.
- **No time limit without a stop.** R715's rule stays.
- **No per-file progress for the drop.** It is not needed for a Cancel.
- **No arming of the stop when the drop's request closes.** It would stop attaching when the person leaves the screen, and lose the per-file answers (ruling 4).
- **No audit entry for "Stop waiting".** It is not a change; the change it ends is taken back through its existing path, which records nothing (R715 D; copy-abandon.test.ts "no new audit event").

## 3. Points for the coordinator's ruling

The tasks follow each recommendation.

1. **Where the 30 s are counted from, once a stop is asked.**
   - The direction asks how long the person waits after pressing. The code today (source-stop.ts:108-115) starts the limit at the stop: another 30 s, even after 10 minutes of silence.
   - Options:
     - (a) count from the last answer (or from the start of the read). A press while the notice shows lets go at once, and the same holds for a lock or a close.
     - (b) keep counting from the stop, with the notice saying "Stopping can take up to 30 seconds."
   - (a) changes R715's T1 wording, "counted from the stop", but not its rule ("a stop AND 30 s without an answer"). A lock asked during a long silence then lets go at once.
   - **Recommend (a).**
2. **A notice only for a wait INSIDE a change.**
   - Only those hold every project's saving (B).
   - **Recommend yes.**
3. **How every screen learns it.**
   - Options:
     - (a) one new App-level event stream: +1 connection per window;
     - (b) the same, as a shared provider that screens may later adopt;
     - (c) only the screens that already listen.
   - (c) misses About, Appearance and others.
   - The cost of (a) is one connection. On the busiest screen that is about 3 streams of the browser's 6 per host; WebKit's figure is not verified.
   - **Recommend (a)**, with a WebKit end-to-end check that the library screen still loads (Review 5).
4. **The drop's Cancel.**
   - Options:
     - (a) an attach id and a stop route: the request answers file by file, honestly;
     - (b) the request's close arms the stop: smaller, but the answers are lost, an answering copy may still finish unseen, and leaving the screen stops the attach.
   - **Recommend (a).**
5. **The folder on the screen.**
   - Shown: its last name only, on the project's own screens.
   - Omitted from the event: while an encrypted project is locked or its lock is pending, and for files in the library's own folder.
   - **Recommend as written.**
6. **New sentences N1–N4, the button "Stop waiting", the button "Stop attaching"** (and, under 1(b), "Stopping can take up to 30 seconds."): word for word as in section 2. **Recommend as written.**
7. **Bulk Import:** the person's stop stops the batch, resumable, in R715's existing sentence (F). **Recommend yes.**

## 4. The implementation plan

**The way of working** is that of `.superpowers/sdd/PLAN/impl-common-reader.md`.

**Read first:**
- Rulings R26, R247, R379, R386, R715, R717, R721 and R729, with `grep -n -E "Ruling R(26|247|379|386|715|717|721|729)\b" docs/handoff/LEDGER.md | cut -c1-3500`;
- `docs/superpowers/plans/2026-12-01-a-source-that-stops-answering.md` sections 2 and 6;
- this design.

**Tests first.** A wait goes through `sourceTest.clock` / the new `sourceTest.waitClock`, or a fake timer. A held promise is released in `finally` and by `onTestFinished`.

**Waves:** 1: T1, T3, T4 (disjoint files). 2: T2, from the join of T1 and T3.

### T1 (wave 1): the engine knows the wait and can end it

**Files**
- Modify: `lib/fs/source-stop.ts`, `lib/repo/state.ts`, `lib/repo/mutate.ts` (`runMutation` only), `lib/repo/repo.ts` (the `Repo` class), `lib/index.ts`, `lib/import/attach.ts` (`stopped`, :565-573), `lib/import/bulk/run.ts` (`stopCondition`, :1293-1297).
- Create: `lib/fs/source-wait.test.ts`, `lib/repo/source-wait-stop.test.ts`.

**Produces**
```ts
// fs/source-stop.ts
export class SourceWaitStoppedError extends Error {}  // name "SourceWaitStoppedError", message "Waiting for a file was stopped."
export interface WaitClock extends SourceClock { now(): number }
// sourceTest gains: waitClock?: WaitClock   (NODE_ENV=test only; else real unref'd timers and Date.now)
export interface SourceWaitHandle { answered(): void; end(givenUp: boolean): void }
export interface SourceWaitReport { begin(path: string): SourceWaitHandle }
export function withSourceWaitReport<T>(report: SourceWaitReport | undefined, fn: () => Promise<T>): Promise<T>;
export function stallWatch(stop: AbortSignal | undefined, onStall: () => void, path?: string): { progress(): void; dispose(): void };
//   with `path` and a report in scope: begin(path); progress() → answered(); dispose() → end(false); fire → end(true).
//   It always keeps the time of the last answer. Under ruling 1(a), the stall timer is armed for
//   max(0, SOURCE_STALL_MS − (now − lastAnswer)) on sourceTest.clock, with now from waitClock ?? Date.now.
export function sourceWaitTracker(onChange: (silent: { path: string; since: number } | undefined, ended?: "given-up") => void): SourceWaitReport;
//   One lazy timer per begun read, on waitClock: when it fires it compares now with the last answer.
//   Silent for ≥ SOURCE_STALL_MS → onChange({path, since}); not yet → re-armed for the remainder.
//   answered() after a report → onChange(undefined). end(true) → onChange(undefined, "given-up").

// repo/state.ts — RepoCore
export interface SourceWait { readonly id: string; readonly projectId: string; readonly path: string; readonly stopping: boolean }
sourceWaitReport(projectId: string): SourceWaitReport;          // used by runMutation
sourceWait(): SourceWait | undefined;
onSourceWait(fn: (wait: SourceWait | undefined, ended?: "given-up") => void): () => void;
stopSourceWait(id: string): boolean;   // true and askRunningTurnToEnd(new SourceWaitStoppedError()) only when `id` is the wait of the RUNNING turn
// askRunningTurnToEnd: when a wait is reported in the running turn, it is re-emitted with stopping: true.
// When a turn ends (enqueue's finally, :352-355), a wait still recorded for it is cleared and emitted as undefined.
```
- **`runMutation`** (mutate.ts:496) runs its body inside `withSourceWaitReport(core.sourceWaitReport(projectId), …)`.
- **The `Repo` class** exposes `sourceWait()`, `onSourceWait(fn)` and `stopSourceWait(id)`.
- **`index.ts`** exports `SourceWaitStoppedError` and `type SourceWait`.
- **`stallWatch` is told its path** by `stallable` (source-stop.ts:204), the copy (atomic.ts:253) and the hash (atomic.ts:346).
- **attach.ts `stopped`:** `err.reason instanceof SourceWaitStoppedError` → `failed(path, REASONS.notAnswering)`, whatever the step. This is checked after the closing and lock checks.
- **run.ts `stopCondition`:** `SourceWaitStoppedError` → `new SourceFolderNotAnsweringError()`.

**Tests, in `source-wait.test.ts`** (`importChange` from test-kit; the copy held by `sourceTest.before("copy")`; a virtual `waitClock`)
- "a copy silent for SOURCE_STALL_MS inside a change is reported once, with its project id and path; one that answers every 29 s is never reported":
  - `onSourceWait` is called once with `{ projectId, path, stopping: false }`;
  - over 10 advances of 29 s with a chunk between them, it is never called.
- "a chunk after the report clears it, and a later silence reports a new id".
- "the wait is cleared on every way out": `it.each(["success", "an EIO from the source", "give-up", "a throw in the change after the copy", "a turn that ends with the watch never disposed"])`. In each case, `sourceWait()` is undefined afterwards and the last call has `undefined`.
- "a read outside a change (Bulk Import's own `stallable`, run.ts:1334) is never reported".
- "no stall timer runs before a stop while a wait is reported": the stall clock's `armed()` is 0. This proves R715's rule is unchanged.

**Tests, in `source-wait-stop.test.ts`**
- "stopSourceWait(id) after 31 s of silence: the change rejects SourceAbandonedError with a SourceWaitStoppedError reason once the stall clock fires its 0-ms timer; no temporary file, no marker, no new audit line; the hold is not yet released; the next turn runs". The ruling 1(b) variant expects a 30 000-ms timer instead.
- "after 10 s of silence: the timer armed is the remaining 20 000 ms" (ruling 1(a)).
- "a stale id (that turn has ended and the next one waits) answers false and arms nothing": the next turn's `turnStop()` is not aborted.
- "a lock with a key while a wait is reported: re-emitted with stopping true; on give-up, ended 'given-up'".
- "a lock of a project that is not encrypted: stopping stays false (R717)".
- "the library's close: the listener's last call is undefined before close() resolves".
- "attach: a copy given up by stopSourceWait answers failed 'The folder did not answer. Try again when it is reachable.'"
- "Bulk Import: a group copy given up by stopSourceWait stops the batch with the R715 sentence; the seam saw exactly one copy per file".
- "watched folder: a copy given up by stopSourceWait leaves the watch not answering, and the file comes in once the read is released".

**Must not change** (run them): `fs/source-stop.test.ts`, `fs/atomic-abandon.test.ts`, `repo/copy-abandon.test.ts` (its `armed()` counts at :138-396), `import/attach-abandon.test.ts`, `import/bulk/bulk-abandon.test.ts`, `import/watch-abandon.test.ts`, `repo/key-lock-race.test.ts`, `repo/lock-stop.test.ts`; then `pnpm --filter @ao/library typecheck`.

**Commit:** `feat(library): know when a change waits on a silent source, and end that wait on request (FR-783)`

### T2 (wave 2): the service says it and takes the stop

**Files**
- Modify: `svc/state.ts` (session open/close, `libraryState`), `svc/events.ts` (`EventType` + `"source.wait"`), `svc/routes/libraries.ts` (the stop route), `svc/routes/sources.ts` (the attach id and its stop).
- Create: `svc/source-wait.test.ts`, with the setup of `source-stops.test.ts`.

**Consumes:** T1's `Repo.sourceWait` / `onSourceWait` / `stopSourceWait`, `sourceTest.waitClock`; T3's `SourceWaitView` (shared).

**Produces**
```jsonc
// event "source.wait"
{ "wait": { "id": "…", "projectId": "…", "project": "Health study", "folder": "Fieldwork audio", "stopping": false } | null,
  "ended": "given-up" }            // "ended" only when the wait ended by a give-up
// library.state (open) gains: "sourceWait": <the same view> | null
// POST /libraries/source-wait/stop   body { "id": string ≤ 64 }  → 200 { "stopped": boolean }   (requireSession)
// POST /projects/:id/attach           body gains optional "attachId": /^[A-Za-z0-9-]{8,64}$/
// POST /projects/:id/attach/stop      body { "attachId": string }  → 200 { "stopped": boolean }
```
- **The session subscribes** with `onSourceWait` at open and unsubscribes at close. On close, the cached view is set to null and `library.state` follows.
- **`folder` = `basename(dirname(path))`.** It is omitted when:
  - the project is encrypted and its key is not in memory, or a lock of it is pending (`repo.lockStopOf(projectId).aborted`, lib/repo/projects.ts:599);
  - the path lies inside the library's root (as `scrubPaths` tells roots, `state.roots`).
- **`project`** is the name from `listProjects()`, as `libraryState` does (state.ts:1983).
- **The attach:** the route keeps `Map<"${projectId}:${attachId}", AbortController>` on the session, passes `stop: ac.signal` to `attachFiles`, and deletes the entry in `finally`. The request's close does NOT abort it.

**Tests** (`source-wait.test.ts`)
- "GET /events opens with library.state sourceWait: null; after 30 s of silence of a dropped file's copy, source.wait carries { id, projectId, project, folder, stopping: false }": the raw frame contains neither the file's name nor the folder's full path.
- "POST /libraries/source-wait/stop {id}: { stopped: true }; the attach answers failed with FOLDER_NOT_ANSWERING_TEXT; source.wait { wait: null, ended: 'given-up' } follows".
- "a stale id: { stopped: false }".
- "an encrypted project: folder present while unlocked; after POST /projects/:id/lock the next source.wait has no folder; the wait ends once the stall clock fires".
- "a file inside the library's folder is reported with no folder".
- "the service's log lines during and after the wait contain neither the folder's name nor the file's name".
- "POST /projects/:id/attach/stop while file 1's hash is held: { stopped: true }; the attach answers at once: file 1 and file 2 cancelled with no reason".
- "attach/stop with an unknown id: { stopped: false }; an attach without attachId behaves as before".
- "aborting the attach request does not stop the attach: its file is created".
- "the service's close: a new stream's library.state has sourceWait null".

**Must not change:** `source-stops.test.ts`, `close-during-attach.test.ts` (:205, :210), `attach-asked-to-wait.test.ts`; `pnpm --filter @ao/library-service typecheck`.

**Commit:** `feat(service): say when a change waits on a silent file, and stop that wait (FR-783)`

### T3 (wave 1): the notice on every screen

**Files**
- Create: `ui/components/SourceWaitNotice.tsx`, `ui/components/SourceWaitNotice.test.tsx`, `ui/api/sourceWait.ts`.
- Modify: `ui/App.tsx` (render `<SourceWaitNotice client loc />` before the route in `routeFor`'s fragment, App.tsx:81-86), `ui/api/client.ts` (`EventType` + `"source.wait"`, :46), `ui/test/service.ts` (a default `GET /events` handler: `sse([])`; `onUnhandledRequest: "error"` refuses any request without one, :28-31), `shared/api/sources.ts` (`SourceWaitView`).

**Produces**
- `export interface SourceWaitView { id: string; projectId: string; project: string; folder?: string; stopping: boolean }` (shared).
- `sourceWaitApi(client).stop(id): Promise<{ stopped: boolean }>`.
- Sentences N1, N2, N3, the button and its accessible name, as in section 2 (constants exported from the component for tests).

**How it works**
- It has its own stream loop, as in routes/governance.tsx:83-115 (`STREAM_OPEN_TIMEOUT_MS`, `STREAM_QUIET_TIMEOUT_MS`, a pause, then again).
- `library.state` sets the view from `sourceWait`; `open: false` clears it.
- `source.wait` sets the view.
- A lost stream clears it.
- The live region `<div role="status">` is always rendered (empty when no wait), so it is announced when it fills.
- Tokens only (`ao-banner ao-banner--warn`).

**Tests**
- "no wait: an empty status region and no button".
- "a wait shown on another project's screen: N1 with the project's name as user text, no folder; document.activeElement is unchanged".
- "on that project's own screen (?project=): N2 with the folder".
- "Stop waiting: one POST with the id on a double click; the button reads Stopping… and is disabled".
- "stopping true from the service: Stopping… with no request".
- "wait null with no 'ended': the notice goes with no sentence".
- "after this window's stop, ended 'given-up': N3; gone after a navigation".
- "a lost stream clears the notice; the reopened stream's library.state brings it back".
- "library.state open: false clears it".
- In App.test.tsx: "the notice shows on the About screen".

**Must not change:** every test file that renders `<App` (App.test.tsx, reachability.test.tsx, dialogs.r145.test.tsx, theme/AppearanceProvider.test.tsx, pathFields.shell.test.tsx, screens/YourLibrary.test.tsx, SearchSources.test.tsx, AppearanceSettings.test.tsx, NewProject.outcome.test.tsx, ExtensionPairing.test.tsx). A test that counts `/events` openings must be told apart, not loosened: report it if one breaks. Also run `pnpm --filter @ao/ui run lint:css` and `lint:colours`.

**Commit:** `feat(ui): a notice on every screen when saving waits on a silent file (FR-783)`

### T4 (wave 1): the drop's "Stop attaching"

**Files**
- Modify: `ui/api/library.ts` (`sources.attach(pid, paths, toSourceId?, attachId?)`, `sources.stopAttach(pid, attachId)`), `ui/screens/Library.tsx` (the attach at :731-743, the button beside the DropZone at :1108, the `cancelled` line at :1113-1119).
- Create: `ui/screens/Library.attachStop.test.tsx`.

**Produces**
- `attachId = crypto.randomUUID()` per drop.
- The button "Stop attaching", then "Stopping…".
- N4, "{name} — Not added: attaching was stopped.", for a `cancelled` outcome with NO reason.
- A `cancelled` outcome with a reason keeps `ATTACH_CLOSED_TEXT`.

**Tests**
- "while attaching, Stop attaching sits beside Attaching…; pressed (twice), one POST /attach/stop with the attach's attachId; Stopping…, disabled".
- "a cancelled outcome with no reason reads 'paper.pdf — Not added: attaching was stopped.'".
- "a cancelled outcome with the closing reason still reads ATTACH_CLOSED_TEXT".
- "a failed outcome with the folder sentence reads 'paper.pdf — Not added: The folder did not answer. Try again when it is reachable.'".
- "{ stopped: false } changes nothing; the attach's own answer is shown".
- "leaving the screen while attaching sends no stop".

**Must not change:** `Library.test.tsx` (if it asserts the attach body exactly, the added `attachId` is asserted there; report it, do not loosen it), `DropZone.test.tsx`, `DropZone.shell.test.tsx`; lint:css and lint:colours.

**Commit:** `feat(ui): a drop that waits can be stopped (FR-783)`

## 5. Review focus

1. **Stopping the wrong change.** A press that arrives just after the stuck turn ended must not end the next, answering change, possibly another project's save. Pinned by T1 "a stale id … arms nothing" and T2 "a stale id".
2. **A notice that lies or lingers.** It must not say "broken"; it must go when the file answers and with the session; and a stuck notice must not survive a lost stream. Pinned by T1 "cleared on every way out" (five cases), T3 "wait null…", "a lost stream clears…" and "open: false clears it".
3. **A slow, answering copy cut or flagged.** Pinned by T1 "one that answers every 29 s is never reported" and "no stall timer runs before a stop" (R715's rule unchanged), and copy-abandon.test.ts unchanged.
4. **A name or path where it should not be.** The full path or file name must not reach the screen or a log; the folder must not show for a locked encrypted project or on another project's screen. Pinned by T2 "the raw frame contains neither…", "log lines … contain neither…", "after POST lock … no folder", and T3 "another project's screen … no folder".
5. **The extra stream starving the screen.** An App-level stream that, added to the screen's own, keeps requests from going out, or breaks the many `<App` tests. Pinned by T3's run of every `<App` test, plus one WebKit end-to-end run of the library screen with a drop (`pnpm e2e -- --app-only --trace off`) by T3's reviewer.

## 6. The coordinator's rulings (Ruling R735; they bind every task, and some ADD to a task)

1. **Point 1: (a).** Once a stop is asked, the 30 seconds are counted from the file's LAST ANSWER (for a read that has no chunks: from its start), not from the stop. A press of "Stop waiting" while the notice shows therefore lets the file go at once, and so does a lock or a close asked during a long silence. Round 19's rule is unchanged: nothing is given up without a stop, and never before 30 seconds without an answer. Round 19's tests that pinned "another 30 seconds after the stop although the silence came first" are changed and NAMED in T1's report; every other test of those files passes unchanged. The sentence "Stopping can take up to 30 seconds." is not built.
2. **The clock of the silence (adds to T1).** The real clock behind `waitClock` is the monotonic one (`performance.now()`), never `Date.now()`: setting the Mac's clock must not make a silence or hide one. What a sleep of the Mac in the middle of a copy does is not settled by reading and goes on the owner's list of Mac checks.
3. **Point 2: yes, and narrower (adds to T1).** The notice is for a wait inside a change, and only while a READ of the source is outstanding. Time the copy spends in its OWN write to the library's disk is not the source's silence: the tracker is told when the copy turns to its own write and when the next read begins, and no wait is reported for a write that does not return. Test: "a copy whose own write is held for 60 s is never reported". If the copy's loop cannot tell the two apart, that is NEEDS A RULING, with what the loop awaits. A library whose own disk stops answering is not this notice's subject; it is listed (FR-786).
4. **Point 3: (a), one App-level stream.** It uses the same rules for opening, the quiet limit and opening again as the screens' streams (R659 as amended by R707): no second set of rules. T3's report carries a table of the event streams open on each screen after the change, with the largest count; its reviewer runs the library screen with a drop once in WebKit. **Adds to T3:** (i) the default `GET /events` handler of the test harness keeps the stream OPEN AND SILENT until the request is aborted: it must not end at once, or the notice would reopen it in a loop in every test; (ii) say what `GET /events` answers when NO library is open (the chooser), and prove the notice then stays quiet: no sentence, no request loop faster than the screens' own pause.
5. **Point 4: (a), an attach id and a stop route.** The page makes the id. It does NOT rely on `crypto.randomUUID` (the interface uses it nowhere, and it needs a secure context the shell's own address may not be): `crypto.getRandomValues`, 16 bytes as hex, which fits the route's pattern.
6. **Point 5: as written.** The folder's last name and the project's name are shown through `UserText`. The service keeps the view only while the wait lasts.
7. **Point 6: the sentences, word for word (these replace N1–N4 of section 2).**
   - **N1** (any screen that is not of that project): "The app is waiting for a file that is being brought into “{project}”. Its folder has not answered for more than 30 seconds, and until it does, nothing can be saved in any project. A file on a network or cloud drive may still be on its way."
   - **N2** (that project's own screens, when the folder may be shown): "The app is waiting for a file from the folder “{folder}” that is being brought into “{project}”. The folder has not answered for more than 30 seconds, and until it does, nothing can be saved in any project. A file on a network or cloud drive may still be on its way."
   - **The button:** "Stop waiting"; accessible name "Stop waiting for the file being brought into {project}"; once pressed, or when the service says `stopping`: "Stopping…", disabled.
   - **N3** (in the window that pressed, after the give-up; until the person leaves the screen): "The app has stopped waiting for that file. Nothing of it was saved."
   - **The drop's button:** "Stop attaching"; once pressed: "Stopping…", disabled.
   - **N4** (a file let go by "Stop attaching": outcome `cancelled` with no reason): "{name} — Not added: Attaching was stopped before this file was added."
8. **Point 7: yes.** In Bulk Import the person's stop stops the batch, resumable, with round 19's sentence. A watched folder goes on watching and says its own "This folder is not answering…".
9. **Not changed by this piece, and said so on the owner's page:** an unlock asked while a change waits still shows "Unlocking…" until the wait ends (the project is in fact unlocked); the two reads that wait on the queue still show "Reading…". The notice now says why.
10. **"Stop waiting" writes no audit line** (it is not a change, and the change it ends is taken back without a trace, as round 19 ruled). It is open to any window of the session.
11. **Who builds what.** Wave 1, at the same time: T1 (`kg-3b`, `r20-t1-wait-engine`), T3 (`kg-4`, `r20-t3-notice`), T4 (`kg-5`, `r20-t4-drop`), each from build request 19 (ed9d4b6). Wave 2: T2 (the service) from the join of T1 and T3. Reports `task-R20-T<n>-report.md`; reviews `task-R20-T<n>-review.md`.
