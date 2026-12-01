# When the library's own disk stops answering, a screen says so (FR-786): design and plan

Code read: worktree `.claude/worktrees/reader-main`, branch `claude/pdf-reader-highlights`, commit 7a7125e (build request 20). All line numbers are of that commit. Found by reading only; nothing was run, and no stalled disk was tried.

Short paths: `lib/` = `packages/library/src/`, `svc/` = `apps/library-service/src/`, `ui/` = `packages/ui/src/`, `shared/` = `packages/shared/src/`, `shell/` = `apps/desktop/src-tauri/src/`.

## 1. The facts

### A. Where a change writes to the library's disk, and what can be seen waiting

The order of a typical change (a new source with its copy). "Sync" means a call that runs on the service's ONE JavaScript thread; "async" means it runs in one of the 16 file threads (svc/../scripts/launcher.mjs:25) while the service goes on.

| Step | Call (file:line) | Sync / async |
|---|---|---|
| Policy read | `governance.yaml`, lib/repo/mutate.ts:396-399 → lib/repo/io.ts:16-23 | async |
| Containment check | `assertContained` (lstat, realpath), io.ts:41-63, via mutate.ts:224-226 | async |
| Marker line (every step's line, written before the step) | `TxnLog.add` lib/repo/txn.ts:174-181 → `writeSmallFileAtomic` lib/fs/atomic.ts:191-194 → `writeFileAtomicSync` :148-183 (openSync, writeFileSync, fsyncSync, renameSync, the folder's fsync) | **sync** on macOS and Linux (async only on Windows) |
| Marker folder, a folder made | txn.ts:177; mutate.ts:248, :255 → txn.ts:231 | async |
| A small file ≤ 256 KiB (`source.json` and the like) | mutate.ts:276 (`SMALL_FILE_BYTES`, :47) | **sync** |
| A larger file | `writeFileAtomic`, atomic.ts:120-141 | async |
| The copy: temporary file, each chunk, fsync, rename | atomic.ts:247, :306, :315, :318 → :103-106 | async |
| Completion line | txn.ts:225-227 → `add` | **sync** |
| Change log, audit line, sealed reason | `appendDurable` io.ts:120-165 (lstatSync, openSync, writeSync, fsyncSync), via changelog-store.ts:35, audit-store.ts:216, mutate.ts:535-557 | **sync** |
| Trash, marker removal | mutate.ts:336; txn.ts:739-744 | async |
| The index after the commit | better-sqlite3 on `<library>/library.sqlite` (lib/index/db.ts:11, :22, :60-75; WAL :77), via mutate.ts:605-611 | **sync** |
| Take-back on failure | `undoEntries` txn.ts:471 | async (mostly) |

What follows:
- **A sync call that does not return stops the whole service.** No request is answered, no event is sent, no timer fires: not the event stream's keep-alive (svc/routes/libraries.ts:665), not the forced exit's 90 s (svc/main.ts:94), not the lock file's heartbeat (lib/lock.ts:126-175). The handler of the end of standard input does not run either. Nothing inside the service can then say anything. Only the shell's kill after 95 s ends it (shell/lib.rs:47, shell/service.rs:303-322).
- **Screens' reads are sync too when they use the index** (every list and every search). Whether SQLite reaches the disk for a read depends on its cache, which cannot be known here (E).
- **An async call that does not return** holds one file thread and the write queue. The service goes on and could say so.
- **Only one async wait is seen today:** the copy's own write. `ownWrite()` / `nextRead()` bracket it (atomic.ts:304-308), and the tracker is told `writing(true)` (lib/fs/source-stop.ts:318-323). By R735 3 and R742 I1 it is deliberately NOT reported (:291-294) and has no limit (:220-225).
- **The smallest addition is therefore not one per write** (most of them would freeze the reporter with them), but a **probe of the library's folder** (section 2). It is cleared when the probe answers, when the library's close has returned, and with the process.
- **The library's own disk is already watched in the engine, but nobody starts the watch.** `watchAvailability` (lib/reconnect.ts:1348-1415) polls `library.json` every 5 s and would make the library read-only "offline". It is exported (lib/index.ts:102) and started nowhere in the service. Its probe has no limit: a `stat` that never answers leaves it silent for good (:1395-1401, the `inflight` guard). So the banner "Offline — reconnecting when … returns" (ui/components/StatusBanner.tsx:260) is never shown today.

### B. What waits behind a stuck own write today, and what each screen shows

| Who | Waits? (file:line) | What the screen shows meanwhile |
|---|---|---|
| A save, in any project | yes: the library-wide write queue (lib/repo/state.ts:400-402; mutate.ts:498) | its own busy state; acts have no time limit (ui/api/firstRead.ts:1-4) |
| A lock (encrypted, key in memory) | the route answers at once (svc/routes/projects.ts:188-213). The key is wiped only when the stuck change ends (lib/repo/projects.ts:595-598). Its purge touches the index, which is sync (:572-585) | "locked" at once (R386 b) |
| An unlock | the key enters at once; its audit line waits for the queue (as in round 20's table) | "Unlocking…" until the folder answers |
| Close the library | waits without limit: `stopWatches` (svc/state.ts:1597), then `lib.close` → drain → `whenIdle` (:1615-1625; lib/library.ts:498-506; lib/repo/state.ts:259-265, :360-363; R247 d). The keys are cleared only after (svc/state.ts:1626) | "Switch library" goes to the chooser at once and does not wait (ui/routes/library.tsx:199-201); the old library's keys stay in memory until its close returns |
| Quit | see D | the closing window after 2 s (shell/closing.rs:27): "Your library is being closed safely. This can take up to a minute and a half." (:22) |
| Backup, move, Bulk Import, watched folders, captures | each needs a queue turn or reads the same folder | their own progress stops; nothing says why |
| Screens' reads | index reads are sync (A); file reads are async | "The library service did not answer in time." after 20 s (firstRead.ts:9; ui/api/client.ts:169). True, but the cause is not given |
| The event stream | an open stream keeps its keep-alive while the service runs. **A new stream does not open:** `GET /events` first awaits `projectWarnings` (svc/routes/libraries.ts:659), which reads every project's files (svc/state.ts:2164-2184) | not opened within 20 s (client.ts:123), so tried again every 22 s. Round 20's table ("does not wait") holds only while the folder answers |
| The next start of the app | `reopenLast` reads the same folder (svc/main.ts:114) | the chooser waits (not built here; E) |

### C. What round 20's notice needs for a second kind

- **The event `source.wait`** is published in two places: svc/state.ts:1188-1193 and :1561. Its payload is `{ wait, ended? }`. The service's tests assert it with exact `toEqual` (svc/source-wait.test.ts:347, :357, :378, :388, :447, :472, :484, :499, :527). A second kind must therefore come as **a second key in frames of its own**. The existing frames must stay byte for byte.
- **`library.state`:** its open form is at svc/state.ts:2010-2045 and its closed form is `{ open: false }` (:2012). The new key is present only when it is not null, so no existing shape changes.
- **The component** `ui/components/SourceWaitNotice.tsx`:
  - It takes the wait from `library.state` and `source.wait` (:135-153), and clears it on `open: false` (:139) and on a lost stream (:163).
  - A frame without `wait` clears the wait today (`sourceWaitOf(undefined)`, ui/api/sourceWait.ts:25-31). This must change: a frame without `wait` leaves the wait as it is.
  - Its stream already tells "no answer" apart from "not reached": the quiet limit and the opening limit throw `noAnswerInTime()`, with the message `SERVICE_NO_ANSWER` (client.ts:169-175).
- **Its tests:** ui/components/SourceWaitNotice.test.tsx. Exactly one test asserts what a stream given up for silence does: "the quiet limit (R744 M3)" (:545-559), which expects an empty region. It changes under ruling 3.
- **What must not change for the first kind:** N1, N2, N3, the button and its accessible name, the stop request, the focus rules (R744 I1), the failed-stop sentence (R744 I2), and `sourceWaitOf`'s acceptance of a view.

### D. Lock, close and quit, step by step

Two cases. "Loop free": the stuck call is async. "Frozen": the stuck call is sync.

| | Loop free | Frozen |
|---|---|---|
| **Lock** | 1. The route marks the project locked for all but the running turn (lib/crypto/keys.ts:275-282) and purges its in-memory content (projects.ts:572-585). 2. It asks the running turn to end (:595). Only a SOURCE read is given up that way; the own write has no limit. 3. It answers `{ unlocked: false }` at once. 4. The key is wiped when the stuck change ends, so not before the folder answers or the process ends. | The request is not answered. The screen's act has no limit, so it shows its busy state. If the lock arrives while the service still runs and its purge is the call that freezes, the same happens. |
| **Close** | `closeLibrary`: the session is dropped and `source.wait` is cleared (svc/state.ts:1553-1561). Batches are suspended within 60 s, then cancelled within 60 s. `stopWatches` and `lib.close` wait without limit (R247 d). The route never answers while the folder is silent. | not answered |
| **Quit** | 1. The shell closes the service's standard input. 2. The service starts its orderly stop (main.ts:86-99). 3. The close waits as above. 4. At 90 s, `endService(1, { forced: true })` runs the exit listeners (exiftool's children ended, the log flushed) and then SIGKILLs the service (svc/end-process.ts). 5. The shell sees the process group gone. | 1. Nothing in the service runs. 2. The shell SIGKILLs the process group at 95 s and waits up to 5 + 5 s (shell/service.rs:303-322). 3. Exiftool's children die with the group. 4. The log's last lines may be lost. |
| **The closing window** | after 2 s, with its existing sentence (true: at most about 95 s) | same |

**Is the lock's promise kept while a write is stuck?** No. It ends only with the change or with the process. Until then the following stays in memory:
- the project's key: hidden from all but the stuck turn, but not zeroed;
- the stuck change's own data: the record being saved and its lines before sealing;
- for an encrypted copy, up to about a megabyte of the file's content in clear, because the encryption works in 1 MiB pieces (lib/crypto/format.ts:24).

After a quit, all of this goes when the process goes: ≤ 90 s from the quit, or ≤ 95 s when frozen.

**Why the key cannot simply be wiped now:**
- `encryptStream` checks for a live key only when it is made (format.ts:224-225).
- If the stuck write later returned, the copy's next pieces would be sealed under a zeroed key, which is a known key.
- R379 exists for exactly this, and it stays.

**What is left on the disk after a kill, and how the next open puts it right:**
- **The marker** `.tmp/txn-<id>.json`, if its line reached the disk. The next open rolls the change back (lib/repo/repo.ts:681, txn.ts:1173). This is said once as "a change interrupted before it was audited was rolled back" (repo.ts:592).
- **A half-written copy** `<dest>.tmp-<hex>`. It is removed with the folder the change made, or by the roll-back's sweep in an existing folder (txn.ts:705, FR-784).
- **A torn or extra line** in the change log or the audit log. It is cut back to the size recorded before the append (io.ts:139-140, the "append" line).
- **A leftover of the marker's own temporary file.** It is swept (repo.ts:553-558).
- **The lock file.** It is taken over: same computer, process gone (lib/lock.ts:50-54).
- **If the marker line itself was the write that never returned,** the step it announced was never taken.
- All of this holds only for what the network share really kept (E).

### E. What cannot be promised (for the owner's page)

**Only a real network share, a real disk pulled out and a real Mac can show:**
- Whether a share that stops answering makes calls **hang** (then this notice) or **fail** after the Mac's own limit. If they fail, the change fails, its take-back may fail too, and the existing "could only be partly rolled back" path follows.
- That an external disk pulled out normally makes calls fail at once, which is not silence. The app does not notice a folder that has gone (`watchAvailability` is never started: A).
- Whether the index's reads reach the disk, which decides whether looking at screens freezes the service.
- Whether the probe's `stat` of `library.json` is answered from the Mac's cache while writes hang. If so, the notice comes later or not at all.
- Whether a SIGKILL ends a process caught inside a hung share. If it does not, the shell exits after about 105 s and the process holds a file thread, and its lock, until it ends. The lock goes stale 120 s after its last heartbeat (lock.ts:15).
- What the share kept of the writes acknowledged before the kill. The next open's take-back relies on the marker having reached the server.
- How the monotonic clock and WebKit's timers behave across a Mac's sleep during a silence.
- Whether a library on a silent share also makes the next start wait at the chooser.

**What a test here can hold:**
- a probe held by an injected `stat` that never resolves, timed by an injected clock;
- a stream held by the test's service stand-in (MSW);
- a real frozen thread, in a child process whose main thread is held in a synchronous open of a FIFO.

**What a test here cannot hold:** any of the Mac's or the share's own behaviour.

## 2. The design

### What the person sees

**Case 1: the service still answers, and the library's folder has not answered for more than 30 seconds.** A notice appears at the top of every screen, in the same place and with the same live region as round 20's:

- **L1:** "The folder your library is kept in has not answered for more than 30 seconds. Until it answers, nothing can be saved in any project, and some screens may not load. If the library is on a network drive or an external disk, check that it is connected and can be reached; the app goes on by itself when the folder answers."
- **L1, then also, while a lock of an encrypted project waits:** "A project you locked is shown as locked, but its key stays in the app's memory until the folder answers or you quit the app."
- **No button.** Every way out of a change writes to that same folder: the take-back, the marker's removal, the audit. The only stop that works is quitting, and L2 names it.
- **While L1 shows, round 20's notice is not shown,** button included. Its change is the one waiting, and "Stop waiting" would only start a take-back on the silent folder.
- **L1 goes, with no sentence, when the folder answers.** It stays through a close of the library until that close has returned, and through the chooser.

**Case 2: the service itself has not answered for more than a minute.** This is the frozen case, or anything else that silences it. The notice's own event stream was given up for no answer and nothing was heard for its quiet limit (60 s). The notice says:

- **L2:** "The app's library service has not answered for more than a minute. This can happen when the folder your library is kept in stops answering, for example on a network drive or an external disk that is no longer connected. Check that it is connected and can be reached; the app goes on by itself when it answers. If it does not, quit the app: quitting can then take up to a minute and a half, and a change that could not be finished is undone the next time the library is opened."
- **L2 goes** when a new stream opens; its `library.state` then says what holds.
- **A stream that was refused or ended clears the notice, as today.** That is a service gone, and the shell says so itself (shell/lib.rs:216-233).

**The screens' own sentence** "The library service did not answer in time." stays. It is true, and L1 or L2 now gives the cause. No screen's limit changes.

**Lock, close and quit** behave exactly as in D. The closing window keeps its sentence, which stays true.

### What each part gains

**Engine (T1).** One new function, `watchLibraryFolder`.
- Every 5 s it asks for the `stat` of `<library>/library.json`, one at a time.
- A probe in flight for 30 s (`SOURCE_STALL_MS`, one number), counted on the monotonic clock (R735 2), makes the folder "not answering".
- Its answer, or an error, clears it. An error is an answer: the folder is there and said something.
- At most one file thread is ever held by it.

**Service (T2).**
- It starts that watch for each library it opens, and stops it only once that library's close has returned.
- It publishes `source.wait` frames `{ libraryFolder: { lockWaiting } | null }`. These are separate from the source frames, which stay byte for byte.
- `library.state` (open and closed) carries `libraryFolder` while it is not null.
- `GET /events` no longer awaits `projectWarnings` while the folder is not answering. It opens at once with the warnings last read.
- Nothing of it is logged. It carries no name and no path.

**Interface (T3).** `SourceWaitNotice` gains L1, the lock sentence and L2, with their order: L2 over L1 over round 20's N1, N2 and N3.

### What stays exactly as it is

- No time limit on any write of the library's (R247 d, R379).
- The copy's own write is still not counted as the source's silence (R735 3).
- The quit's 90 s and 95 s.
- The closing window.
- The screens' limits.
- Every round 20 sentence and frame.

### Not built, and why

- **No "Stop waiting" for this kind:** no stop works without writing to the silent folder.
- **No wipe of a key under a stuck write:** R379, for the reason in D.
- **No moving of the sync writes or the index off the service's thread:** see ruling 1. It touches the core of R26: the marker, `appendDurable` and better-sqlite3.
- **No watchdog thread telling the shell:** ruling 1 (c).
- **No starting of `watchAvailability`'s "offline" switch:** a folder that is gone is a different fault; ruling 7.
- **No stop for the exiftool reads of the library's own copies:** ruling 6.
- **Nothing for the chooser waiting at the next start:** listed under E.

## 3. Points for the coordinator's ruling

The tasks follow every recommendation.

1. **The direction does not fit the code: the service cannot always say it.**
   - The marker, small files, the change log, the audit and the index are written by sync calls (A). A write of the library's that does not return there stops the service whole, so no event can be sent.
   - Options:
     (a) the service says what it can see (L1, from a probe), and the interface says what only it can see, its own stream gone silent (L2);
     (b) move the change's sync writes and the index into file threads or a worker: large, it touches R26's core and every test of it;
     (c) a watchdog thread in the service that writes a line the shell reads, and the shell shows a dialog: Rust plus a worker, provable only on a Mac.
   - **Recommend (a).** Keep (c) listed in case the owner's Mac check shows the frozen case is the usual one.
2. **A probe of the folder, not a watch on each write.**
   - A watch per write sees only the async ones, spread over about ten places in five files.
   - The probe also covers reads, the close, backups and the queues.
   - It costs one `stat` every 5 s while a library is open; whether that keeps an external disk from sleeping is a Mac check.
   - Its weakness: a share could answer `stat` from cache while writes hang (E).
   - **Recommend the probe,** with 5 s and the one 30 s number.
3. **R735 4 / R744 M3 amended: a stream given up for no answer shows L2** instead of clearing. A stream refused or ended still clears. The test "the quiet limit (R744 M3)" changes from "the region is empty" to "the region says L2", and is named in T3's report. **Recommend yes.**
4. **The lock's promise is not kept while a write is stuck (D), and is said.**
   - The key is not wiped under the stuck change (R379 stays).
   - L1's lock sentence tells the person, and the owner's page says what stays and for how long.
   - **Recommend yes, with the sentence as written.**
5. **`GET /events` must not wait on a silent folder.**
   - Today a stream opened after the folder fell silent never opens (B), so L1 could reach only windows whose stream was already open.
   - The mend: while the folder is not answering, the stream opens with the warnings last read.
   - **Recommend yes, in T2.**
6. **Exiftool reads of the library's own copies: not built, and FR-786's entry corrected.**
   - **The viewing copy's check** (lib/import/proxies.ts:340-343):
     - what it reads is a decrypted copy written just before into `<library>/.tmp` (:318), on the same disk;
     - what waits behind it: the proxy queue's next job, and `dispose()` at the library's close (proxies.ts:191-196, svc/state.ts:1599);
     - a failure is safe: "the copy's metadata could not be read", so the proxy is not used.
   - **The export's location check** (lib/export/project-export.ts:610-614):
     - what it reads is a copy in `<library>/.tmp/worker-export-…` (:553-554);
     - what waits behind it: that export;
     - a failure is safe: the file is treated as located, so it is left out.
   - **What the exiftool limit means for both:** each is bounded by exiftool's 120 s (lib/extract/exif.ts:18), which ends the child process.
   - **Why round 19's `abandonable` is not cheap here:**
     - it would free the caller only for the exiftool part: the step before and the step after use the same silent disk;
     - it would not end the exiftool child (no per-task cancel), which keeps one of the 2 exiftool processes;
     - it would register a library folder as an outstanding source folder.
   - **"The file check" (lib/find/file-check.ts:484) is not an exiftool read at all.** It reads PDF and EPUB in the service itself, and it is already under the run's stop and a 60 s limit (lib/find/runner.ts:166, :1159-1173, :2281, :3414).
   - **Recommend:** nothing built; the entry corrected to say this.
7. **A new list entry:** a library folder that is GONE (calls fail rather than hang) is never noticed. `watchAvailability` is never started, so the "Offline —" banner is never shown, and a change then fails into the existing roll-back warnings. **Recommend listing it** (Minor; a separate design).
8. **Size.**
   - Three tasks of one agent each: T1 small, T2 medium, T3 small to medium.
   - The smallest honest first piece is T3's L2 alone (interface only). It says something true in the frozen case, where nothing else can.
   - **Recommend building all three** in one round.

## 4. The implementation plan

**Way of working:** that of `.superpowers/sdd/PLAN/impl-common-reader.md`.

**Read first:**
- the rulings R26, R247, R379, R386, R715, R735, R742 and R744, with `grep -n -E "Ruling R(26|247|379|386|715|735|742|744)\b" docs/handoff/LEDGER.md | cut -c1-3500`;
- the two plans `docs/superpowers/plans/2026-12-01-a-source-that-stops-answering.md` and `…-waiting-on-a-drive-is-said-and-can-be-stopped.md`, sections 2 and 6;
- this design.

**Tests first.** Any wait goes through the injected clock. A held promise is released in `finally` and by `onTestFinished`.

**Waves:**
- Wave 1, at the same time: T1 and T3. The shapes are fixed here, and T3 owns the shared type.
- Wave 2: T2, from the join of T1 and T3.

### T1 (wave 1): the engine probes the library's folder

**Files**
- Create: `lib/fs/library-folder-watch.ts`, `lib/fs/library-folder-watch.test.ts`.
- Modify: `lib/index.ts` (the exports).

**Produces**
```ts
export const LIBRARY_PROBE_EVERY_MS = 5_000;
export interface FolderWatchClock { setInterval(fn: () => void, ms: number): unknown; clearInterval(h: unknown): void; now(): number }
export interface LibraryFolderWatch { silent(): boolean; stop(): void }
export function watchLibraryFolder(
  root: string,
  onChange: (silent: boolean) => void,
  opts?: { stat?: (path: string) => Promise<unknown>; clock?: FolderWatchClock },
): LibraryFolderWatch;
```

**The rule**
- **At each tick:**
  - with no probe in flight, it starts `stat(join(root, "library.json"))` and notes `now()`;
  - with one in flight for ≥ `SOURCE_STALL_MS` (imported from `source-stop.ts`) and not yet silent, it becomes silent and calls `onChange(true)` once.
- **When the probe settles** (an answer or an error), a silent watch calls `onChange(false)`.
- **`stop()`** clears the interval. A probe that settles afterwards calls nothing.
- **Defaults:** `fsp.stat`; an unref'd `setInterval`; `performance.now()`. Never `Date.now()` (R735 2).
- **Logging:** none.

**Tests** (`library-folder-watch.test.ts`, a manual clock that holds `now` and fires the interval)
- "a folder that answers every probe is never silent, and at most one stat is in flight": 20 ticks with each probe answered → no `onChange`; the stat spy never has two pending.
- "a probe held for 30 s makes the folder silent once; its answer clears it; a second hold is a second report": the calls are `[true]`, then `[true, false]`, then `[true, false, true]`.
- "a probe held 29 s and then answered never makes it silent".
- "an error from the stat is an answer": `it.each(["ENOENT", "EIO"])`, a rejection at 31 s → `[true, false]`; a rejection at 1 s → no call.
- "while one probe is held, further ticks start no second stat": 20 ticks → 1 call.
- "stop(): no tick runs; a held probe released after stop calls nothing".
- "without a clock, the time is the monotonic one": with `Date.now` moved forward a year inside a `try/finally`, a held probe is not silent before the fake interval's 30 s.

**Must not change:** `fs/source-stop.test.ts`, `reconnect.test.ts`; `pnpm --filter @ao/library typecheck`.

**Commit:** `feat(library): a probe that knows when the library's own folder stops answering (FR-786)`

### T2 (wave 2): the service says it

**Files**
- Modify:
  - `svc/state.ts`: the watches; `libraryFolderView()`; the publishing; `libraryState` (both forms); `closeLibrary` (stop after `lib.close` returns, :1615-1626); `adopt` (start, :909-987, and stop on a failed adopt);
  - `svc/routes/libraries.ts:657-660`: `GET /events`;
  - `svc/routes/projects.ts:188-213`: the lock publishes again;
  - `StateOptions`: test seam `watchLibraryFolder?`.
- Create: `svc/library-folder.test.ts`, with the set-up of `source-wait.test.ts`.

**Consumes:** T1's `watchLibraryFolder`, `LibraryFolderWatch`; T3's `LibraryFolderView`.

**Produces**
```jsonc
// event "source.wait", a frame of its own (round 20's frames unchanged):
{ "libraryFolder": { "lockWaiting": false } }   // the folder has not answered for 30 s
{ "libraryFolder": null }                        // it answered, or its library's close has returned
// library.state (open, and the closed form { open: false }): "libraryFolder": { "lockWaiting": boolean }, only while not null
```
- **Which watches:** one per opened library (`Map<Library, LibraryFolderWatch>`), started in `adopt` and stopped after that library's `lib.close()` has returned. A close stuck on the folder therefore keeps the notice true.
- **`lockWaiting`:** some encrypted project of a silent library has `repo.lockPending(id)`. The lock route, after `lockProject`, publishes again if the folder is silent, and again in the lock promise's `finally`.
- **Publishing:** directly through `events.publish`, never through `publishState`, which re-reads warnings on the same folder (svc/state.ts:2200-2205).
- **`GET /events`:** `if (s && !state.libraryFolderSilent()) await state.projectWarnings(s)`.

**Tests** (`library-folder.test.ts`; the probe injected through `StateOptions.watchLibraryFolder` with a held `stat` and a manual clock)
- "GET /events opens with no libraryFolder; a probe held for 30 s sends source.wait { libraryFolder: { lockWaiting: false } }; released, { libraryFolder: null }".
- "round 20's frames are unchanged": a source wait reported meanwhile still arrives as `{ wait: … }`, with no `libraryFolder` key.
- "while the folder is silent, a new GET /events opens at once with libraryFolder set": `projectWarnings` spied to a promise that never settles; the first frame arrives.
- "while the folder answers, GET /events still awaits the project warnings": the same spy, and the stream does not open.
- "an encrypted project locked while a change holds the queue and the folder is silent: lockWaiting true; once the change ends, false". The change is held by `sourceTest.before("copy")`.
- "the library's close while the folder is silent: the closed library.state carries libraryFolder until the close has returned; afterwards null and no further frame".
- "the raw frames and the service's log lines contain neither the library's path nor its folder's name".
- "probe (FIFO; skipped on win32): a child Node process whose main thread is held in a synchronous open of a FIFO answers no HTTP request and fires no timer until the FIFO is opened". This is the evidence for A's first fact, kept as a guard.

**Must not change:** `source-wait.test.ts`, `source-stops.test.ts`, `close-during-attach.test.ts` (:205, :210), `attach-asked-to-wait.test.ts`; `pnpm --filter @ao/library-service typecheck`.

**Commit:** `feat(service): say when the library's own folder stops answering (FR-786)`

### T3 (wave 1): the notice says it

**Files**
- Modify: `ui/components/SourceWaitNotice.tsx`, `ui/components/SourceWaitNotice.test.tsx`, `ui/api/sourceWait.ts` (`libraryFolderOf`), `shared/api/sources.ts` (`LibraryFolderView`), `ui/App.test.tsx`.

**Produces**
- `export interface LibraryFolderView { lockWaiting: boolean }` (shared).
- Exported constants:
  - `L1_TEXT`, `L1_LOCK_TEXT`, `L2_TEXT`, word for word as in section 2;
  - `L2_AFTER_MS = STREAM_QUIET_TIMEOUT_MS`.

**How it works**
- **Frames:**
  - a frame with the key `wait` sets the source wait; a frame with the key `libraryFolder` sets the folder's state;
  - a frame without a key leaves that state as it was (today a frame without `wait` clears it: changed);
  - `library.state` sets both, with an absent `libraryFolder` read as null;
  - `open: false` clears the source wait only.
- **"Last heard"** is the time of the last frame or keep-alive, on the component's clock (`performance.now`, injectable as a prop for tests).
- **When L2 shows:**
  - a stream that ends by throwing `noAnswerInTime()` while nothing has been heard for `streamQuietMs` sets L2;
  - any other end clears everything, as today;
  - the next opened stream's first frame clears L2.
- **The order shown:**
  - L2;
  - otherwise L1, plus `L1_LOCK_TEXT` when `lockWaiting`, with no button;
  - otherwise round 20's N1, N2 and N3, unchanged.
- **Unchanged:** the region is always rendered; focus never moves; tokens only.

**Tests**
- "the library's folder not answering (library.state): L1 on any screen, no button; document.activeElement unchanged".
- "lockWaiting: L1 and then the lock sentence".
- "L1 and a source wait together: L1 only, no Stop waiting"; "the folder answers: N1 back with its button".
- "a source.wait frame with only libraryFolder leaves the source wait as it was, and one with only wait leaves the folder as it was".
- "library.state open: false with libraryFolder: L1 stays; without it: cleared".
- "the quiet limit (R744 M3), amended": a stream silent past the limit shows L2, not an empty region. The stream is opened again after the pause, and its `library.state` takes L2 away.
- "a stream not opened within its limit: L2 only once nothing has been heard for streamQuietMs; before that nothing is said".
- "a stream refused (could not be reached) or ended: cleared as before; no L2".
- In `App.test.tsx`: "L1 shows on the About screen".

**Must not change:** every other test of `SourceWaitNotice.test.tsx`, and every test file that renders `<App` (the list in round 20's T3). Also run `pnpm --filter @ao/ui run lint:css` and `lint:colours`.

**Commit:** `feat(ui): the notice says when the library's folder or the service stops answering (FR-786)`

## 5. Review focus

1. **A notice that lies or lingers.** L1 must not show for a folder that answers (wrong start time, a probe error counted as silence), and must go when it answers. Pinned by T1's "29 s and then answered", "an error … is an answer" and "second hold"; T2's "released, { libraryFolder: null }".
2. **The probe becoming a load.** It must hold one thread at most, and stop with its library. Pinned by T1's "at most one stat in flight", "no second stat" and "stop()"; T2's "after the close has returned … no further frame".
3. **A name or path where it should not be.** Pinned by T2's "raw frames and … log lines contain neither…".
4. **L2 crying wolf, or hiding a real notice.** L2 must not show for a refused stream, a short silence or a stream that merely ended. L1 must not keep "Stop waiting" from showing once the folder answers. Pinned by T3's "refused … or ended", "not opened within its limit…" and "the folder answers: N1 back".
5. **Round 20 broken.** The source frames must not change shape. `GET /events` must not skip the warnings while the folder answers. A frame of one kind must not clear the other. Pinned by T2's "round 20's frames are unchanged" and "still awaits the project warnings"; T3's "a source.wait frame with only libraryFolder…"; and `source-wait.test.ts` unchanged.

## 6. The coordinator's rulings (Ruling R758; they bind every task, and some ADD to a task)

1. **Point 1: (a).** The service says what it can see (L1, from a probe); the interface says what only it can see, its own stream gone silent (L2). The watchdog of (c) is not built and stays listed under FR-786.
2. **Point 2: the probe**, every 5 s, silent after `SOURCE_STALL_MS` (30 s), one `stat` in flight at most. Its weakness (a share that answers `stat` from its cache while writes hang) is accepted and said on the owner's page. A probe that never answers holds one of the 16 file threads until the process ends, also after its library is closed: accepted.
3. **A busy thread is not a silent folder (adds to T1).** The interval's tick runs on the service's one thread. If that thread was held for more than 30 s by long work of its own, the tick that runs first afterwards would find the probe "in flight" although the disk answered long ago and only the answer's callback has not run yet. So: when a tick finds the probe 30 s in flight, the watch first lets the pending answers run ONCE (`setImmediate`; in `FolderWatchClock` as `defer(fn: () => void): void`) and declares silence only if the probe is still unanswered then. Test, added to T1's list: "a probe whose answer is already waiting when the 30 s tick runs is not silence" (the held `stat` is released in the same turn as the tick, before the deferred check: no `onChange`).
4. **Point 3: yes, and harder (changes T3).** One no-answer is not enough for L2: a stream that was given up for no answer (the quiet limit, or not opened within its limit) is tried again after the usual pause, and **L2 shows only when that next attempt, too, gets no answer within its limit** and nothing has been heard for `streamQuietMs`. Between the first no-answer and the second: round 20's source notice (N1, N2, N3 and its button) is cleared as today (R744 M3 stands for it); **L1, if it was showing, stays** (it is still true). A stream refused or ended clears everything, as today. The next opened stream's first frame takes L2 away. T3's tests "the quiet limit (R744 M3), amended" and "a stream not opened within its limit…" are written to this rule: after ONE no-answer the region holds no L2 (and still L1 if it had it); after the second, L2.
5. **The sentences, word for word: L1, the lock sentence and L2 as section 2 has them.** They are fixed; a better wording is proposed in a report, not built.
6. **Point 4: yes.** No key is wiped under a stuck write (R379 stays); the lock sentence says what is so.
7. **Point 5: yes, in T2.** `GET /events` opens without waiting for the project warnings while the folder is silent.
8. **Point 6: nothing is built for the exiftool reads of the library's own copies**; FR-786's entry is corrected by the coordinator (the file check is not an exiftool read and already has a stop and a 60 s limit; the other two are bounded by exiftool's 120 s and fail safe).
9. **Point 7: listed as FR-795** (a library folder that is GONE is never noticed; `watchAvailability` is started nowhere, so the "Offline" banner never shows). Its design is commissioned at once and takes T1's `watchLibraryFolder` as given ("an error is an answer" stays true here: gone is not silent).
10. **Point 8: all three tasks are built in round 21.** Wave 1, at the same time: T1 (worktree `kg-1-look`, branch `r21-t1-folder-probe`) and T3 (worktree `agent-aec5814627adb9fd4`, branch `r21-t3-folder-notice`), each from build request 20 (7a7125e). Wave 2: T2 (`r21-t2-folder-service`) from the join of T1 and T3. Reports `.superpowers/sdd/PLAN/task-R21-T<n>-report.md`; each task then gets a fresh reviewer.
11. **For T3's reviewer to press on (not the implementer's to solve):** is there any work of the service that keeps its one thread for more than 80 seconds without yielding (an index rebuild, a large export, a backup's hashing)? L2 would then show while nothing is wrong. If one exists, it is listed, and L2's words are looked at again.
12. **Nothing identifying anywhere:** the frames, the state and the log carry no path and no name; the notice names no folder.
