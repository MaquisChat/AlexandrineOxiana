# A source that stops answering (FR-780): design and plan

Code read: worktree `.claude/worktrees/reader-main`, branch `claude/pdf-reader-highlights`, commit 605215c. All line numbers below are of that commit. Found by reading only; the fault has not been reproduced.

## 1. In plain words (for the owner)

**What goes wrong today.** When you bring in a file that sits on a network share or a cloud folder, the app reads it. If that drive stops answering in the middle of a read, the read neither ends nor fails. When this happens while the file is being copied into the library, everything that waits for that copy waits too. That covers locking any project (its key stays in memory), closing the library, and stopping a watched folder. If the read hangs before the copy (while the app looks at the file), only that file's project queue and whatever is waiting for it are held. Quitting is already limited: after 95 seconds the app ends the library service by force. The half-made change is then undone when the library is next opened.

**What will be different.**
- When you lock a project, close the library or quit while a copy is stuck, the app stops waiting for that copy once its drive has given no answer for 30 seconds. It then undoes the half-made change at once, cleanly, and goes on. The lock wipes the key, the library closes and its lock file is released.
- If the read is stuck before the copy, a stop (a lock, a close, a watched folder being stopped, an import being cancelled) lets go of the file at once. Nothing had been written.
- You are told this in sentences the app already uses. For example: "The project is locked. Unlock it, then try again.", "The library was closed or went offline before ... was attached, so nothing was changed." and "The folder did not answer. Try again when it is reachable."
- If you drop a file again from a folder whose earlier read is still stuck, the app refuses it at once with "The folder did not answer. Try again when it is reachable." It does not start a second stuck read. A watched folder in that state shows "This folder is not answering…".

**What will not change.**
- A file on a slow drive that keeps answering is never cut off, however large: a 4 GB video copies to its end. A lock or a close waits for such a copy exactly as it does today.
- Nothing is given up unless someone asked for a stop.

**What cannot be promised.** A read stuck inside the operating system cannot be cancelled. It keeps one of the service's 16 file threads busy until the drive answers or the app ends. If too many pile up, the service can slow down or freeze until you quit. On quitting, the app's existing 95-second forced stop remains the last resort.

## 2. The design

### A. Every await on a source file

"Before" means before the governed change. Those reads hold the project's store turn (`serialStore`, `import/project-queue.ts:29`), which is per project, and whoever awaits the caller. "Inside" means inside `runMutation` (`repo/mutate.ts:484`). Those reads hold the write queue `core.serial` (`repo/state.ts:276`), which is **library-wide**, and with it every project's writes, every lock (`serialNext`, `repo/projects.ts:577`) and the library's close (`drain` → `whenIdle`, `repo/state.ts:232-239`).

| Caller | Await (file:line) | Before / inside | Process | Who waits on it |
|---|---|---|---|---|
| Drag-and-drop attach | realpath `realOrNearest`, attach.ts:421; in-library check :422 | before (in store turn) | in-process | route request; project's store turn |
| ″ | `fsp.stat`, attach.ts:423 | before | in-process | ″ |
| ″ | type sniff `fileTypeFromFile`, attach.ts:435 | before | in-process (file-type opens the file) | ″ |
| ″ | hash `sha256File`, attach.ts:446 → common.ts:55 | before | in-process | ″ |
| ″ | metadata onto a source `extractMetadata`, attach.ts:297 | before | in-process (pdf.ts:47, mobi.ts:80, html.ts:23, zip.ts:61) or **exiftool child** for images and video (exif.ts:150) | ″ |
| ″ | sidecars `findSidecars`, attach.ts:333 (sidecar.ts:54) | before | in-process | ″ |
| ″ | `resolveItem`, attach.ts:335: metadata resolve.ts:321, sidecar reads :584, lookups | before | in-process + exiftool | ″ |
| ″ | copy onto a source: attach.ts:303 → repo.ts:1056 → assets.ts:363 → mutate.ts:272 → atomic.ts:247 | **inside** | in-process | write queue: every lock, the library's close |
| ″ | copy of a new source: attach.ts:361 → sources.ts:624 → mutate.ts:272 → atomic.ts:247 | **inside** | in-process | ″ |
| Watched folder | the same attach: import watch.ts:2009; bring-in watch.ts:2561/2846; standalone act watch.ts:2750 | as attach | as attach | the job in hand → `stopWith` awaits `loopDone` (watch.ts:2536) |
| Bulk Import | stat run.ts:1510; realpath via `outside.check` :1514; sniff :1532; hash :1543; sidecars + `resolveItem` :1607 | before (NOT in the store turn) | in-process + exiftool | the run only (`handle.done`) |
| ″ | `revalidate`: realpath/lstat, run.ts:1781-1782 | before (in store turn) | in-process | the run; project's store turn |
| ″ | group copy `createSourcesRefusing`, run.ts:1868; single `createSourceRefusing`, :1943; merge `addFiles`: hash :2406 and copy :2410 | **inside** | in-process | write queue |
| ″ | linked file's hash, sources.ts:621 | **inside** | in-process | write queue |
| Consent form | lstat consent-docs.ts:78; sniff :83; hash :88; metadata :101 | before (no store turn) | in-process + exiftool | route request |
| ″ | copy via `createSourceRefusing`, :107 | **inside** | in-process | write queue |

**Out of scope:**
- Capture (`capture/browser-capture.ts:166`), Find's handed-over files (`find/runner.ts:3409`), held files (`repo/review.ts:671`), the Zotero Web import and `bulk/review.ts:201` all copy files the app itself put in the library's work folder. They are on the library's own disk, and if that disk hangs everything hangs.
- The Zotero desktop, Calibre and RIS adapters feed Bulk Import, so their FILES are covered by the Bulk Import task. Their own scans (for example a `metadata.db` on a share) hold only the run.
- The dry run (run.ts:2781-2905) holds only its request. The service's close already bounds that (`IN_FLIGHT_WAIT_MS` 60 s, server.ts:49).

### B. Who waits, and how

| Waiter | What it awaits (file:line) | Bounded today? |
|---|---|---|
| Watch stop `stopWith` | `gate.giveUpNow()` (watch.ts:2527) gives up GATED calls only; queued jobs refused (:2531); then `await loopDone` (:2536): the job in hand → attach | no |
| `lockProject` (projects.ts:533-584, R379) | aborts `lockStops` at once (:539, lookups only); then the key is wiped at once if the queue is idle (:570), else as `serialNext` after the running turn (:577) | no, if a read inside a change hangs. A read hanging before a change does NOT hold the lock. The lock route does not await the lock (routes/projects.ts:181) and does not stop watches. |
| Library close (library.ts:488-509, R247 d) | `drains` → `whenIdle` of the write queue (state.ts:232-239); not the store turns | no, if a read inside a change hangs |
| Service close (server.ts:419-449; state.ts:1525-1600) | `beginClosing` (s.closing abort) → in-flight requests ≤ 60 s → `closeLibrary`: suspend batches ≤ `SUSPEND_TIMEOUT_MS` 60 s (state.ts:321), then cancel and ≤ 60 s; `stopWatches` (:1567) **unbounded**; tasks ≤ `CLOSE_GRACE_MS` 30 s; 5 s; `lib.close` **unbounded** | partly |
| Service process | `FORCE_EXIT_MS` 90 s → `process.exit(1)` (main.ts:61, :85-90) | yes, but see ruling 6 |
| Desktop quit | `SHUTDOWN_GRACE` 95 s (src-tauri/src/lib.rs:47) → `Service::stop` → SIGKILL to the service's process group, which includes exiftool, then 5 s + 5 s (service.rs:302-322) | **yes**: the quit is already bounded |
| After a kill | the marker (`.tmp/txn-<id>.json`) is rolled back at the next open (repo.ts:655, txn.ts:1126) | — |

So FR-780's text needs one correction. Only reads INSIDE a change hold the lock and the library's close. Reads before a change hold only their project's store turn and their waiters: the watch's stop, the service's close through `stopWatches` and in-flight requests, and the bulk run. Because the write queue is library-wide, a stuck copy in project A also holds a lock of project B.

### C. Node's file threads

- The built service and the dev script set `UV_THREADPOOL_SIZE=16` as their very first statement (apps/library-service/scripts/launcher.mjs:25, dev.mjs:10). Test runs have libuv's default of 4.
- Each stuck read holds one thread until the drive answers. Today they pile up at most one per project store turn (attach, watch imports), one per bulk run (it waits on that item for ever), one per watched folder (the gate allows one call per folder, watch.ts:468; attach's reads run while the watch loop waits), one per consent drop, and one per dry run.
- After the mend, a stop lets the caller go on, so a NEW read could be started on the same hung folder: a person dropping the file again, a resumed batch, a restarted watch. Therefore:
  - Every abandoned read is registered, with its path, until it settles (`noteAbandonedRead`).
  - Attach and the consent form refuse a file whose folder (`dirname` of its real path) has an outstanding abandoned read, before reading anything, with the existing "The folder did not answer…" sentence.
  - Bulk Import stops the batch, resumable, before reading.
  - A watch that stops with an outstanding read under its folder records it with the watch's own `noteFolderCallOutstanding` (watch.ts:649). The next watch of that folder then adopts it and starts "not answering", issuing no call (watch.ts:2600-2604), exactly as the folder gate does today.
- **Decided:** the key is the folder, not the mount (a mount cannot be told reliably). Only ABANDONED reads count, not reads in flight: we cannot tell stuck from slow without a time limit, and serialising every read per folder would slow down answering drives. So a file from ANOTHER folder of the same hung share still takes a new thread after each stop. Each such pile-up needs a human stop per file, and 16 threads leave room.
- What keeps the rest alive is only the remaining threads. If all 16 are held, every file operation of the service waits, and so do `crypto.scrypt` (unlock) and zlib, until a drive answers or the app is quit.

### D. The transaction marker when a copy is abandoned

The change's steps, in order:

1. `Tx.copyFile` writes the marker's `created` line (mutate.ts:276).
2. `copyFileAtomic` opens the source (atomic.ts:220, with O_NOFOLLOW for Bulk Import and drag-and-drop to a new source, attach.ts:365) and the temporary file `<dest>.tmp-<hex>` (:223), then streams (:247-263).

**The failure path, as it must run while the read is still pending:**

- **The stream does not end by itself.** Destroying the fs read stream does NOT end the `for await`. Node's `ReadStream._destroy` defers its close until the read in flight returns (`kIsPerformingIO`), and the stream's `error` event comes only after `_destroy` calls back. The copy must therefore destroy the in-process `hasher` and `out` streams (atomic.ts:235, :256) with the abandonment error, so that the `for await` (:258) rejects at once.
- **The catch path, line by line** (atomic.ts:272-280):
  - `raw.destroy()` is synchronous; the file descriptor closes when the stuck read returns. That is the "late answer ignored, handle closed" required, and it needs no code.
  - `await fh.close()` and `removeQuietly(tmp)` act on the library's own disk.
  - **`await srcFh?.close()` (:278) WOULD HANG.** A `FileHandle` closes only after its pending operations release their references. So when the copy was abandoned, this close is started and NOT awaited.
  - The open at :220 is itself a source await, so an abandoned open closes its handle when it answers late.
- **Then `runMutation`'s catch** (mutate.ts:546-574): `log.undo()` takes back the `created` entry. The destination was never renamed, and the temp file is gone. If the change created the source's folder, its `dir` entry removes that folder recursively (txn.ts:629). Then `log.finish()` removes the marker (:551), the turn ends, and a waiting lock or close goes on.
- **What stays on disk:** nothing. If the take-back itself fails, the existing path keeps the marker and refuses writes to the project until the next open (mutate.ts:552-571); that is unchanged.
- **If the process is killed during a stuck copy** (the shell's SIGKILL): the marker stays, and the next open rolls the change back (txn.ts:1126). The temp file is removed with a folder the change created. A temp file in an EXISTING source's `original/` folder stays: `cleanupTempFiles` (atomic.ts:288) has no caller. This is pre-existing and listed, not mended here.
- **A later change of the same project** runs as soon as the turn has ended. The abandoned read holds only its thread. Nothing references the destroyed streams, and the encryption transform's output handle is closed and its file removed before `copyFileAtomic` rejects.

**Why the key is wiped only when nothing can use it.** The lock's `serialNext` turn (projects.ts:577) runs only after the abandoned change's turn has ended. By then:

- the copy's encryption stream (`encryptStream(key…)`, mutate.ts:287) has been destroyed;
- its output file handle has been closed and the file unlinked;
- the take-back has finished (it seals nothing);
- the late read's bytes can only reach a destroyed stream, which drops them.

The key ring hands out its own buffer (keys.ts:294), so the wipe zeroes the buffer that any leftover reference holds. A callback of that turn running later (the stream's `close`) carries the turn's context, but that context no longer admits the key (`admitsOnlyRunningTurn`, state.ts:300) once the key has been removed.

### E. What the person is told (existing sentences, word for word)

| Case | Sentence (where) |
|---|---|
| Drag-and-drop, the library closes | "The library was closed or went offline before {name} was attached, so nothing was changed. Attach it again when the library is open." (`ATTACH_CLOSED_TEXT`, packages/shared/src/api/sources.ts:143-145) |
| Drag-and-drop, its project is locked | "The project is locked. Unlock it, then try again." (`ATTACH_REASONS.locked`, attach.ts:151) |
| Drag-and-drop, a copy given up for another project's lock, or a folder with an outstanding read | "The folder did not answer. Try again when it is reachable." (apps/library-service/src/errors.ts:40, the `FolderNotAnsweringError` answer; now also `ATTACH_REASONS.notAnswering`) |
| Watch: its own import given up by its stop | nothing for the file (it stays unregistered and is looked at next start); the next watch, while the read is outstanding: "This folder is not answering ({provider} may be offline or signed out). Watching goes on when it does." (`WATCH_REASONS.notAnswering`, watch.ts:204) |
| Watch: bring-in given up by the stop | 409 "Watching of this folder stopped before this could be done, so nothing was changed. Try again." (errors.ts:39) |
| Watch: import given up by the lock | status "The project is locked; new files are imported when it is unlocked." (`WATCH_REASONS.locked`, watch.ts:189) |
| Bulk Import: lock | note "The project was locked during the import; unlock it and resume the batch." (run.ts:1112) |
| Bulk Import: close | batch left paused, or shown "interrupted" (run.ts:1092-1099; no note) |
| Bulk Import: cancel | state `cancelled`, resumable (existing) |
| Consent form | the service's existing answers for `ProjectLockedError` (errors.ts:138) and `LibraryClosedError` (:133); `SourceFolderNotAnsweringError` gets errors.ts:40's sentence |
| **Bulk Import resumed while a read of its folder is outstanding** | **no fitting sentence**: proposed in ruling 5 |

### F. How it is tested without a stalled mount and without real timers

- **A held read (deterministic):** `sourceTest.before(step, path)` in the new `fs/source-stop.ts`, honoured only when `NODE_ENV === "test"` (R47). Every source await is wrapped by `abandonable` or `stallable`, which first awaits this hook. A test that returns a promise it never resolves holds that read for ever. The held promise is released in a `finally` and by `onTestFinished`, and pushed onto a `letGoBeforeClose` list that `afterEach` empties BEFORE it closes anything (the FR-776 shape, watch.test.ts:171-180).
- **A real stuck read with real handles (POSIX):** a FIFO made with `mkfifo`. The test opens its writer, which completes the reader's open; then, writing nothing, the reader's `read` sits in a libuv thread. Closing the writer releases it. This proves what the seam cannot: a destroyed stream and a `FileHandle` with a pending read do not settle, and the copy no longer awaits them. The tests are skipped on win32.
- **Open descriptors** are counted with `readdirSync("/dev/fd").length` (macOS and Linux).
- **The stall rule's clock** is injected: `sourceTest.clock` (`setTimeout` / `clearTimeout`) is replaced by a manual clock whose `fire()` runs the armed timer. No product wait uses a real timer. A test's own failure bound uses the existing `within(p, ms, what)` helper (watch.test.ts:182-193). It only shortens a failure; a pass never depends on it.
- **exiftool** is held with the existing `setExifReaderForTests` (exif.ts:140), which never resolves.
- **The watch's own gated calls** keep their existing holds through `deps.fs` (watch.test.ts:765-797; the service's `holdFs` mock, watched-folders-routes.test.ts:10-14).

### The mechanism

1. **Before a change: give up at once.** Every source await is wrapped:

   ```ts
   abandonable(stop, step, path, op, hooks)
   ```

   `stop` combines the caller's own stop, the project's lock stop (`lockStopOf`) and, for attach, the session's closing (`AttachDeps.closing`). When `stop` aborts, the wrapper rejects at once with `SourceAbandonedError`. The operation keeps running in its thread; its late answer goes to `hooks.onLate` (which closes a handle) and is otherwise dropped, and its path is registered as outstanding until it settles. The caller turns the error into an existing outcome. Nothing was written, and the store turn is released.

2. **Inside a change: the stall rule.** Each turn of the write queue gets its own stop, `Turn.stop`. It is aborted:
   - when a lock of ANY project waits for the running turn (`lockAtOnce`);
   - when the library's close begins (its `drain`).

   Inside the change, `Tx.copyFile` passes `copyFileAtomic` a combined stop: the turn's stop plus the caller's own stops, which reach the change through `withSourceStop` (an AsyncLocalStorage, like `whileOpen`, library.ts:579). In the same way, the bulk merge hash and the linked-file hash (sources.ts:621) get `tx.sourceStop()`.

   Once that stop is aborted, the copy is given up only when the source has given **no chunk for `SOURCE_STALL_MS` = 30 s**. Each chunk re-arms the timer. Before any stop, there is no timer at all. The change then fails through its existing failure path (D).

   An answering copy, however slow, therefore finishes. R247 d ("a record already being created finishes before the lock goes") and R379 (the lock waits for the change in progress) keep their letter. A stuck copy holds a lock, a close or a stop for at most 30 s after it was asked for.

3. **No new reads on a folder known to be stuck** (C).

### The bound

| | Read stuck before a change | Copy stuck inside a change | Copy answering slowly |
|---|---|---|---|
| Lock (any project) | not waited for (no turn is held) | key wiped ≤ 30 s after the lock is asked, plus the local take-back | waited for, as R379 says |
| Library close | not waited for | returns ≤ 30 s after `close()`, plus the take-back | waited for, as R247 d says |
| Watch stop | returns at once | ≤ 30 s | waited for (as today) |
| Service close | attach, watch, consent: at once; Bulk Import: ≤ `SUSPEND_TIMEOUT_MS` 60 s, then the cancel gives it up | ≤ 30 s (armed by `beginClosing` for attach and watch, by `suspend` for Bulk Import), overlapping the 60 s | as today (the forced exit at 90 s) |
| Quit | the service ends within the service close above, inside `FORCE_EXIT_MS` 90 s; the shell's 95 s kill stays as the backstop (see ruling 6) | | |

### What is deliberately NOT done

- No time limit on a read that no stop was asked for. A drop that only waits keeps waiting, and so does the project's store turn; if the copy is the stuck step, the whole write queue waits too.
- No cancelling of reads (impossible).
- No change to the desktop shell, which is already bounded.
- No change to exiftool's existing 30 s task limit (exif.ts:19; ruling 7).
- Bulk Import's `suspend` arms only the in-change stall rule. It does not give up a read before the change: a move or a close still waits ≤ 60 s for such a read, then cancels as today.
- No change to the dry run, the adapters' scans, capture, Find or the Zotero Web downloads.
- No sweep of `.tmp-` leftovers after a kill (D; pre-existing).

## 3. The plan

**Fixed way of working:** one implementer agent per task, in its own git worktree, then a fresh adversarial reviewer. Tasks in one wave run at the same time and touch disjoint files.

- **Read first:**
  - `CLAUDE.md`;
  - `.superpowers/sdd/PLAN/impl-common-reader.md`;
  - Rulings R26, R247, R379, R386, R546, R707 and R709 (`grep -n -E "Ruling R(26|247|379|386|546|707|709)\b" docs/handoff/LEDGER.md | cut -c1-3500`);
  - this design.
- **Tests first:** each must fail before its task's change.
- **Run one file:** `NODE_OPTIONS="--use-openssl-ca" nice -n 10 pnpm --filter <package> exec vitest run <path> --testTimeout 120000`. For packages/library, `<package>` is `@ao/library`; for the service it is `@ao/library-service`.
- **Commit** with a Conventional prefix and the session's trailers.

**Waves:** 1: T1. 2: T2, T3. 3: T4, T5.

### T1 (wave 1): the engine can give up a source read

**Files** (all under `packages/library/src/`)
- Create: `fs/source-stop.ts`, `fs/source-stop.test.ts`, `fs/atomic-abandon.test.ts`, `repo/copy-abandon.test.ts`.
- Modify: `fs/atomic.ts`, `import/common.ts`, `repo/state.ts`, `repo/projects.ts`, `repo/mutate.ts`, `repo/sources.ts`, `index.ts`.

**Produces**

```ts
// fs/source-stop.ts
export const SOURCE_STALL_MS = 30_000;
export type SourceStep = "realpath" | "stat" | "sniff" | "hash" | "metadata" | "sidecars" | "open" | "copy";
export class SourceAbandonedError extends Error {          // name "SourceAbandonedError"
  constructor(readonly reason: unknown, readonly step: SourceStep); // message "A file being brought in was let go before it answered."
}
export class SourceFolderNotAnsweringError extends Error {} // name "SourceFolderNotAnsweringError", message "The folder did not answer."
export interface AbandonHooks<T> { onAbandon?: () => void; onLate?: (value: T) => void | Promise<void> }
export function abandonable<T>(stop: AbortSignal | undefined, step: SourceStep, path: string, op: () => Promise<T>, hooks?: AbandonHooks<T>): Promise<T>;
export function stallable<T>(stop: AbortSignal | undefined, step: SourceStep, path: string, op: () => Promise<T>, hooks?: AbandonHooks<T>): Promise<T>;
export function abandonReason(err: SourceAbandonedError): Error; // err.reason when it is an Error, else an Error named "AbortError"
export function withSourceStop<T>(stop: AbortSignal | undefined, fn: () => Promise<T>): Promise<T>;
export function currentSourceStop(): AbortSignal | undefined;
export function noteAbandonedRead(path: string, settled: Promise<unknown>): void;
export function sourceFolderOutstanding(path: string): boolean;              // an abandoned read of a file in dirname(path) has not settled
export function sourceReadsOutstandingUnder(root: string): Promise<void> | undefined; // settles when all under root have
export function abandonedReadsOutstanding(): number;
export interface SourceClock { setTimeout(fn: () => void, ms: number): unknown; clearTimeout(handle: unknown): void }
export const sourceTest: { before?: (step: SourceStep, path: string) => Promise<void>; clock?: SourceClock }; // NODE_ENV=test only
```

- **`abandonable`:**
  - If `stop` is already aborted, it rejects at once and does not call `op`.
  - Otherwise it awaits `sourceTest.before` (test only), then `op`.
  - On abort it rejects `new SourceAbandonedError(stop.reason, step)`, calls `onAbandon`, and calls `noteAbandonedRead(path, <op settled>)`.
  - A late fulfilment goes to `onLate`. Late rejections and `onLate` errors are swallowed.
  - The abort listener is removed when `op` settles first.
- **`stallable`:** the same, except that:
  - `op` runs even when `stop` is already aborted;
  - once `stop` is aborted, it arms `SOURCE_STALL_MS` on the clock (`sourceTest.clock` in tests, else the global timers, `unref`'d);
  - it abandons only if the timer fires while `op` is still pending.
- **`fs/atomic.ts`:**
  - `CopyOptions.stop?: AbortSignal`. If it is aborted, or once it aborts, a stall timer of `SOURCE_STALL_MS` runs, re-armed on each chunk the `hasher` receives. When it fires: `hasher` and `out` are destroyed with `new SourceAbandonedError(stop.reason, "copy")`, and `noteAbandonedRead(src, <raw's "close">)` is called.
  - The `O_NOFOLLOW` source open goes through `stallable(stop, "open", src, …, { onLate: (h) => h.close() })`.
  - `sourceTest.before("copy", src)` is awaited, through `stallable`, after the temp file is open and before the streams are made (R454: nothing awaits between making the streams and the `for await`).
  - In the catch, when abandoned, the source handle's close is started and **not awaited**, and the error rethrown is the `SourceAbandonedError`.
  - `sha256File` (import/common.ts) becomes `sha256File(path: string, opts?: { stop?: AbortSignal; rule?: "at-once" | "when-stalled" })`. "at-once" goes through `abandonable`; "when-stalled" re-arms the stall timer per chunk. On abandonment the stream is destroyed.
- **`repo/state.ts`:**
  - `Turn` gains `readonly stop: AbortController` (a new one per turn).
  - `RepoCore.turnStop(): AbortSignal | undefined` returns the stop of the turn the caller runs in (`inTurn`).
  - `RepoCore.askRunningTurnToEnd(reason: Error): void` aborts the running turn's stop; it is a no-op when idle.
  - The `drain` given to `onClose` (state.ts:232) first calls `askRunningTurnToEnd(new LibraryClosedError())`.
- **`repo/projects.ts` `lockAtOnce`:** in the non-idle branch, before `serialNext`, call `core.askRunningTurnToEnd(new ProjectLockedError(projectId))`.
- **`repo/mutate.ts`:**
  - `Tx.sourceStop(): AbortSignal | undefined` returns `AbortSignal.any` of `core.turnStop()` and `currentSourceStop()`, where present.
  - `copyFile` passes `stop: this.sourceStop()` to `copyFileAtomic`.
- **`repo/sources.ts`:** line 621 becomes `sha256File(abs, { stop: tx.sourceStop(), rule: "when-stalled" })`.
- **`index.ts`:** exports `SourceAbandonedError` and `SourceFolderNotAnsweringError`.

**Tests**

*`source-stop.test.ts`*
- "abandonable: a stop while the read is held rejects at once with SourceAbandonedError carrying the stop's reason and step; the late answer goes to onLate": the rejection's `reason` is the abort reason object and `step` is `"hash"`; once released, `onLate` is called exactly once with the value.
- "abandonable: an already aborted stop starts no read": the `op` spy has 0 calls.
- "stallable: a held read is given up only when the clock fires after the stop": not rejected after abort (checked with a `settled` flag over three `setImmediate` turns); rejects after `clock.fire()`.
- "stallable: a read that answers after the stop and before the clock fires returns its value".
- "an abandoned read is outstanding for its folder until it settles":
  - `sourceFolderOutstanding(join(dir, "other.pdf"))` is true; for a sibling folder it is false;
  - `abandonedReadsOutstanding()` is 1, then 0 after release;
  - `sourceReadsOutstandingUnder(parent)` resolves after release.
- "withSourceStop: the stop is seen inside a write-queue turn begun in its scope, not in one begun outside": uses `importChange` from test-kit.
- "sourceTest is ignored unless NODE_ENV is test": with `NODE_ENV="production"` set inside a `try/finally`, the hook spy has 0 calls.

*`atomic-abandon.test.ts`* (FIFO; `it.skipIf(process.platform === "win32")`)
- "copyFileAtomic: abandoned while its source read is held, it rejects and removes its temporary file before the read is released":
  - after the stop and `clock.fire()`, it rejects with `SourceAbandonedError`;
  - `readdir(destDir)` holds no `/\.tmp-/` and no destination file, and the writer is still open;
  - after the writer writes and closes: still nothing in `destDir`, `sourceReadsOutstandingUnder(fifoDir)` resolves, and the `/dev/fd` count equals the baseline.
- "copyFileAtomic with noFollow: the same, the source handle's close is not awaited": same assertions.
- "copyFileAtomic: abandoned while the source is still opening (no writer yet), the late handle is closed": rejects; after the writer opens and closes, the fd count equals the baseline.
- "copyFileAtomic: a stop re-arms the stall timer on every chunk, so a copy that keeps answering finishes":
  - 5 chunks are written with the stop already aborted;
  - after each chunk, the manual clock shows one armed timer, the previous one cleared;
  - it resolves with the SHA-256 and byte count of the written bytes.
- "copyFileAtomic: with a stop that never aborts, the result is identical to a copy without one".
- "sha256File: abandoned at once while its read is held; the descriptor is closed once the read returns".

*`copy-abandon.test.ts`* (kit from `export/test-kit.ts`; copy held by `sourceTest.before("copy")`)
- "a change whose copy is given up fails while the read is still held: no temp file, no destination, no marker, no new audit event":
  - `walk(projectFolder)` before equals after (no `.tmp-`);
  - `pendingMarkers(root)` is 0;
  - the audit line count is unchanged;
  - the hold is not yet released when these are checked.
- "a later change of the same project runs while the abandoned read is still held".
- "locking an encrypted project while its change's copy is held wipes the key after the clock fires, before the read is released; the change rejects with SourceAbandonedError":
  - `lockProject` is not settled before `fire()` and resolves after;
  - `projectDataKey` gives no key;
  - no `.tmp-` file.
- "locking project B while a change of project A holds its copy arms A's stall rule; B's key is wiped once it fires; A's change is taken back".
- "the library's close returns while a change's copy is held, once the clock fires; after reopening there is no marker and no 'rolled-back-incomplete-write' warning".
- "a lock asked during one turn does not arm the stall rule in the next turn": `turnStop()` in turn 2 is not aborted.
- "a lock or close during a change with no source read changes nothing": the change resolves and its lines open with the real key (key-lock-race.test.ts must still pass unchanged).

**Steps**
1. Write the three new test files and run each: they fail (no module, no option).
2. Build `source-stop.ts`, then `atomic.ts` and `sha256File`, then the turn stop, then `Tx.copyFile`.
3. Run the three new files, plus `fs/atomic.test.ts`, `repo/key-lock-race.test.ts`, `repo/lock-stop.test.ts`, `import/attach-closing.test.ts` and `repo/txn-completion.test.ts`.
4. Run `pnpm --filter @ao/library typecheck`.

**Commit:** `feat(library): give up a source read when a stop is asked (FR-780)`

### T2 (wave 2): drag-and-drop attach and the consent form

**Files**
- Modify: `packages/library/src/import/attach.ts`, `packages/library/src/consent-docs.ts`.
- Create: `packages/library/src/import/attach-abandon.test.ts`, `packages/library/src/consent-docs-abandon.test.ts`.

**Consumes:** T1's `abandonable`, `withSourceStop`, `sourceFolderOutstanding`, `SourceAbandonedError`, `SourceFolderNotAnsweringError`, `abandonReason`.

**Produces**
- `AttachOpts.stop?: AbortSignal`: the caller's own stop.
- `ATTACH_REASONS.notAnswering = "The folder did not answer. Try again when it is reachable."`

**What attach does**
- **Its stop:** in `attachOne`, `now = AbortSignal.any([repo.lockStopOf(projectId), deps.closing?, opts.stop?])`.
- **Before anything is read:** `if (sourceFolderOutstanding(path)) return failed(path, REASONS.notAnswering)`. The check is repeated on `real` once it is known.
- **Every read before the change goes through `abandonable(now, …)`.** These are: `realOrNearest` and `realInsideLibrary` (`"realpath"`), the stat, the sniff, the hash (`sha256File(real, { stop: now })`), `extractMetadata` at :297, and `findSidecars` together with `resolveItem` as one `"metadata"` await.
- **The stores:** `addCapturedOriginal` and each `create(...)` run inside `withSourceStop(AbortSignal.any([deps.closing?, opts.stop?]), …)`.
- **Outcomes, in `attachEach`'s catch:**
  - `SourceFolderNotAnsweringError` → `failed(path, REASONS.notAnswering)`.
  - `SourceAbandonedError` →
    1. `deps.closing?.aborted` or reason `LibraryClosedError` → `cancelled(path)`;
    2. otherwise, reason `ProjectLockedError` with `projectId === projectId` → `failed(path, REASONS.locked)`;
    3. otherwise, step `"copy"` or `"open"` → `failed(path, REASONS.notAnswering)`;
    4. otherwise → `{ path, outcome: "cancelled" }`, with no reason (only a caller that gave `opts.stop` can get this).
- **The comment** at attach.ts:466-471 is rewritten to say this.

**What the consent form does**
- The same wrappers around :76-101, using `repo.lockStopOf(projectId)`; the store at :107 is unchanged (T1's turn stop covers it).
- `SourceAbandonedError` → `throw abandonReason(err)` when the reason is `ProjectLockedError` or `LibraryClosedError`; else `throw new SourceFolderNotAnsweringError()`.
- An outstanding folder → `throw new SourceFolderNotAnsweringError()`.

**Tests** (`attach-abandon.test.ts`; the closing is an `AbortController`; snapshots as in attach-closing.test.ts:92-104)
- `it.each(["stat","sniff","hash","metadata"])` "the library's closing while the %s is held answers cancelled with attachClosedSentence at once; nothing written; the project's store turn is free":
  - `[{ path, outcome: "cancelled", reason: attachClosedSentence("paper.pdf") }]`;
  - the snapshot is unchanged;
  - `serialStore(repo, pid, async () => 1)` resolves while the hold is in place.
- "the library's closing while the copy is held: cancelled after the clock fires; no source, no marker, no temp file".
- "an encrypted project locked while the hash is held: 'The project is locked. Unlock it, then try again.'; the key is wiped before release".
- "opts.stop while the sniff is held: { path, outcome: 'cancelled' } with no reason; the next path of the same call is not read": the seam saw no step for path 2.
- "a second drop from a folder whose read was abandoned and is still held fails at once with 'The folder did not answer. Try again when it is reachable.' and reads nothing".
- "a copy given up because another project was locked answers 'The folder did not answer. Try again when it is reachable.'".
- "a read held and then released with no stop asked: created as before": the outcome is `created` or `needs-review`, as without holds.
- "a metadata read abandoned and answered late leaves no open descriptor and no source": `/dev/fd` count equals the baseline after `sourceReadsOutstandingUnder` resolves.

**Tests** (`consent-docs-abandon.test.ts`)
- "a lock while the consent form's hash is held rejects ProjectLockedError; nothing stored".
- "an outstanding folder: rejects SourceFolderNotAnsweringError and reads nothing".

**Run:** both new files, plus `import/attach.test.ts`, `import/attach-closing.test.ts` and the consent-docs tests.

**Commit:** `fix(library): a drop whose file stops answering lets go at a stop (FR-780)`

### T3 (wave 2): Bulk Import

**Files**
- Modify: `packages/library/src/import/bulk/run.ts`.
- Create: `packages/library/src/import/bulk/bulk-abandon.test.ts`.

**Consumes:** T1, as for T2.

**What changes**
- **The stops:**
  - `Run` gains `private readonly suspendStop = new AbortController()`; `suspend()` (run.ts:870) aborts it with `new BatchSuspendedError()`, a new internal class with name "BatchSuspendedError".
  - `isClosingCut` (run.ts:702) also accepts `BatchSuspendedError`.
  - `atOnce = AbortSignal.any([this.abort.signal, lockStop])`.
  - The scan loop and every flush, from run.ts:1040 to the final flush at :1153, run inside `withSourceStop(AbortSignal.any([this.abort.signal, this.suspendStop.signal]), …)`.
- **Wrapped with `abandonable(atOnce, …)`:** in `prepareFiles`, the stat at :1510, `outside.check`/realpath at :1514, the sniff at :1532 and the hash at :1543. `findSidecars` and `resolveItem` at :1607 are one "metadata" await. `revalidate`'s realpath and lstat are at :1781-1782.
- **Inside the change:** the `addFiles` hash at :2406 becomes `sha256File(f.path, { stop: ops.tx.sourceStop(), rule: "when-stalled" })`.
- **Before the first read of each file:** `if (sourceFolderOutstanding(f.path)) throw new SourceFolderNotAnsweringError()`.
- **Errors:**
  - In `item()`'s catch (run.ts:1222-1240) and in `flushInner`'s rethrow list (:1906), a `SourceAbandonedError` whose reason is `ProjectLockedError` for ANOTHER project becomes `SourceFolderNotAnsweringError`; any other becomes `abandonReason(err)`. This feeds the existing paths: a lock note, a closing cut (paused), and `cancelled` (an `AbortError` with `this.cancelled`).
  - `SourceFolderNotAnsweringError` is rethrown as a batch condition, and is never retried item by item.
  - New `CAUSE_TEXTS` entry (ruling 5): `SourceFolderNotAnsweringError: { item: "a folder of the item did not answer", batch: "a folder it imports from did not answer", itemAction: "Import it again when that folder can be reached.", batchAction: "wait until that folder can be reached, then resume the batch to continue" }`.

**Tests** (`bulk-abandon.test.ts`)
- "cancel while an item's hash is held: the batch ends cancelled at once, before release; the item has no journal line; a resume after release imports it once".
- "a lock while a group's copy is held: once the clock fires the batch stops with 'The project was locked during the import; unlock it and resume the batch.'":
  - the seam saw exactly one `copy` per file (no retry item by item);
  - no source and no marker;
  - the key is wiped before release.
- "suspend while a copy is held: after the clock fires the batch is paused and resumable; the held item has no line".
- "a resume while an earlier read of its folder is outstanding stops at once with 'The import stopped because a folder it imports from did not answer; wait until that folder can be reached, then resume the batch to continue.' and reads nothing".
- "reads held, then released with no stop: the same counts and sources as an unheld run".
- "a 200-item run leaves no abort listener behind on the project's lock stop": `getEventListeners(lockStop, "abort").length` is the same before and after.

**Run:** the new file, plus `bulk.test.ts`, `bulk-closing.test.ts` and `disk-full.test.ts`.

**Commit:** `fix(library): Bulk Import lets go of a file that stops answering (FR-780)`

### T4 (wave 3): watched folders

**Files**
- Modify: `packages/library/src/import/watch.ts`, including its header comment at :34-37 (no longer "left as they are").
- Create: `packages/library/src/import/watch-abandon.test.ts`.

**Consumes:** T1; T2's `AttachOpts.stop` and outcomes.

**What changes**
- **The watch's own stop:** each running watch has `const stopCtl = new AbortController()`. `stopWith` aborts it with `new WatchStoppedError()` straight after `stopped = true` (watch.ts:2521).
- **Passing it to attach:** `stop: stopCtl.signal` is passed to the attaches at :2009 and :2561. The standalone act at :2750 passes none.
- **The import (`importNext`):**
  - An outcome `cancelled` with no reason → `imports.unshift(job)` and return.
  - An outcome `failed` with `ATTACH_REASONS.notAnswering`, where `sourceReadsOutstandingUnder(realRoot)` is defined → `imports.unshift(job)`, `gate.adopt(<it>)`, `goUnreachable(withProvider(WATCH_REASONS.notAnswering, provider))`.
- **The bring-in:** in `io.attach` (:2557-2565), a `cancelled` outcome with no reason while `stopped` → `throw new WatchStoppedError()`.
- **At the stop:** in `stopWith`, after `await loopDone`, if `sourceReadsOutstandingUnder(realRoot)` is defined, `noteFolderCallOutstanding(root, it)` is called.

**Tests** (`watch-abandon.test.ts`; helpers as watch.test.ts:160-215)
- "FR-780: a stop while the watch's import holds the hash returns before the read is released; nothing written; the file is not in the register".
- "FR-780: a stop while the import's copy is held returns once the clock fires; no source, no marker".
- "FR-780: a stop while a bring-in's metadata read is held: the bring-in rejects WatchStoppedError; the stop returns".
- "FR-780: a new watch of the folder while the abandoned read is outstanding starts with WATCH_REASONS.notAnswering and makes no call; after release it scans and imports the file once".
- "FR-780: an encrypted project locked while the watch's hash is held: the key is wiped at once, the status says WATCH_REASONS.locked, and the file comes in after the unlock".
- The FR-776 guard (watch.test.ts:2210) still passes unchanged.

**Run:** the new file, plus `watch.test.ts`, `watch-closing.test.ts` and `watch-local.test.ts`.

**Commit:** `fix(library): a watched folder's stop no longer waits on a file that stopped answering (FR-780)`

### T5 (wave 3): the service

**Files**
- Modify: `apps/library-service/src/errors.ts`. `SourceFolderNotAnsweringError` gets the same 503 answer as `FolderNotAnsweringError` (:40), and is checked before it.
- Create: `apps/library-service/src/source-stops.test.ts`, with the setup of close-during-attach.test.ts:41-60 and the seam imported from `../../../packages/library/src/fs/source-stop.js`.

**Tests**
- "POST /projects/:id/lock while a dropped file's copy is held: the key is wiped once the clock fires, before release; the attach answers failed 'The project is locked. Unlock it, then try again.'".
- "the service's close while a drop's hash and a watch's import are held returns before release; a new service opening the library finds no marker and no warning".
- "the service's close with a Bulk Import held in a hash: the batch is cancelled after the injected suspendTimeoutMs and the close returns before release".
- "POST consent document from a folder with an outstanding read: 503 'The folder did not answer. Try again when it is reachable.'".
- close-during-attach.test.ts:205 and :210 (R247 d, R551 M7) still pass unchanged.

**Run:** the new file and close-during-attach.test.ts; `pnpm --filter @ao/library-service typecheck`.

**Commit:** `test(service): a lock and a close do not wait on a source that stopped answering (FR-780)`

## 4. Review Focus

Each item is pinned by a test added to its task (listed above).
1. **An extractor that does not close its handle** when its read answers after the attach was abandoned (pdf.ts:47, mobi.ts:80, html.ts:23, zip.ts:61, file-type's tokenizer). Pinned by T2's "metadata read abandoned and answered late leaves no open descriptor".
2. **Late-arriving work taking new threads:** the files after an abandoned one in the same call, or a group retried item by item. Pinned by T2's "next path … not read" and T3's "exactly one copy per file".
3. **A stall timer that is not re-armed per chunk** (or armed before any stop), which would cut a slow but answering copy. Pinned by T1's "re-arms … on every chunk" and "a stop that never aborts".
4. **`AbortSignal.any` listeners piling up** on a long-lived lock stop over thousands of items. Pinned by T3's "no abort listener behind".
5. **A turn stop leaking into the next turn**, or a lock that ignores a non-source change (R379 broken). Pinned by T1's "next turn" test and key-lock-race.test.ts unchanged.

## 5. For the coordinator's ruling

The tasks follow every recommendation below.

1. **Inside a change: a stall rule, not "at once".**
   - The direction says: a stop abandons the copy.
   - The code: R247 d and R379 have an answering change finish, and close-during-attach.test.ts:205-216 asserts it. The service's close aborts `s.closing` BEFORE the change's copy has even started (beforeMkdir hold), so "at once" would undo that change and break the test.
   - Options:
     (a) at once, amending R247 d and R379 for changes that read a source;
     (b) give up only after 30 s with no chunk, counted from the stop.
   - **Recommend (b).** It is the only form that never cuts an answering read; the per-chunk limit is the folder gate's own rule (watch.ts:141).
2. **Before a change: at once, a watch's stop included.**
   - A watched file whose reads were under way when the watch stopped now comes in at the next start instead of before the stop returns. Nothing written.
   - **Recommend yes.**
3. **Any project's lock (and the close) arms the running change's stall rule.**
   - The write queue is library-wide (state.ts:276), so B's lock otherwise waits for ever for A's stuck copy.
   - A's file then says "The folder did not answer. Try again when it is reachable." R379 and R386 are unchanged.
   - **Recommend yes.**
4. **FR-780's wording.**
   - The quit is already bounded (shell 95 s, lib.rs:47; service 90 s, main.ts:61).
   - A read before a change never holds a lock or the library's close.
   - **Recommend amending the list entry** to the table in B.
5. **New sentence for Bulk Import:** "The import stopped because a folder it imports from did not answer; wait until that folder can be reached, then resume the batch to continue." (and the item form "a folder of the item did not answer"). It matches `STOPPED_NOTE`, so a resume drops it. **Recommend as written.**
6. **`process.exit` with a stuck thread.**
   - By my reading of libuv (outside this repository; not verified here), its exit destructor joins the thread pool. If so, the service's `process.exit` (main.ts:87-89) may not return while an abandoned read is stuck, and only the shell's 95 s SIGKILL ends it. The library is already closed cleanly by then.
   - Options:
     (a) accept;
     (b) after a clean close, end with `process.kill(process.pid, "SIGKILL")` when `abandonedReadsOutstanding() > 0`.
   - **Recommend a probe first** (a FIFO read held, then `process.exit`). Not in the tasks.
7. **exiftool's existing 30 s task limit** (exif.ts:19).
   - It is a per-file limit that can cut a slow but answering video's metadata. The file is then stored as possibly located (R57).
   - It also ends the child (batch-cluster 19.6.0 `#onTimeout`), which satisfies "the child process is ended". exiftool-vendored offers no per-task cancel that I found, so an abandoned wait does not end it earlier.
   - **Recommend leaving it**, listed as pre-existing.

## 6. The coordinator's rulings on this plan (Ruling R715, 1 December 2026)

The plan is accepted as written, with these rulings. Where a ruling adds to a task, the task's implementer builds it as part of that task.

1. **(coordinator, R715) Inside a change: the stall rule, not "at once"** — as recommended. A copy is given up only when a stop has been asked AND its source has given no chunk for 30 seconds; each chunk re-arms the limit; before any stop there is no limit at all. R247 d and R379 keep their letter. Why not a limit without a stop: a cloud folder's file that is still being fetched by the Mac answers nothing for minutes and is not stuck; only a person's own stop (a lock, a close, a quit, a watch's stop, a cancel) makes it right to let such a read go.
2. **(coordinator, R715) Before a change: at once, a watch's stop included** — as recommended.
3. **(coordinator, R715) Any project's lock, and the library's close, arm the running change's stall rule** — as recommended (the write queue is library-wide).
4. **(coordinator, R715) FR-780's entry in the list is corrected** by the coordinator to the table in section B: the QUIT is already bounded (the shell's 95 s, the service's 90 s); only a copy inside a change holds a lock and the library's close; a read before a change holds its project's store turn and its own waiters. The owner is told of the correction.
5. **(coordinator, R715) The new Bulk Import sentences are accepted as written** and go on the owner's page as new sentences: "The import stopped because a folder it imports from did not answer; wait until that folder can be reached, then resume the batch to continue." and, for one item, "a folder of the item did not answer" with "Import it again when that folder can be reached."
6. **(coordinator, R715) `process.exit` with a stuck thread: T5 probes it and mends it if it hangs.** T5 adds a test that starts a Node child whose read of a FIFO never answers and which then calls `process.exit(1)`, and records whether the child ends (skipped on win32). If it does NOT end: in `apps/library-service/src/main.ts`, wherever the service ends itself (after a clean close, and at the forced exit of `FORCE_EXIT_MS`), it ends with `process.kill(process.pid, "SIGKILL")` instead of `process.exit` when `abandonedReadsOutstanding() > 0` — after everything a clean end writes has been written. Before building that, the implementer reads how the desktop shell treats a service that ends by a signal during a stop the shell itself asked for, and during any other time (`apps/desktop/src-tauri/src/service.rs`): if the shell would show an error, restart the service, or record a crash because of it, that goes under NEEDS A RULING instead. If the probe shows that the child DOES end, nothing is changed and the test stays as a guard.
7. **(coordinator, R715) exiftool's existing 30 s limit per file is left** — as recommended; listed as FR-785.
8. **(coordinator, R715) One number.** `SOURCE_STALL_MS` and the folder gate's `WATCH_FS_TIMEOUT_MS` (watch.ts:141) are the same 30 seconds for the same reason. T1 defines `SOURCE_STALL_MS`; T4 makes the watch's number derive from it (or asserts in a test that the two are equal), so that they cannot drift.
9. **(coordinator, R715) The base and the order.** T1 starts from build request 18 (605215c). T3 (Bulk Import) starts from the integration branch AFTER round 19's batch H is joined, because H changes `import/bulk/run.ts`. T2 starts from T1's reviewed head; T4 from T2's; T5 from the join of T1–T4.
10. **(coordinator, R715) Listed, not in this piece:** FR-783 — while a copy waits on a drive and nobody has asked for a stop, every project's writes wait and no screen says why; and a drop that waits has no cancel. FR-784 — a `.tmp-` file left in an EXISTING source's `original/` folder after the process was killed in a copy is never swept (`cleanupTempFiles`, atomic.ts:288, has no caller). FR-785 — exiftool's 30 s limit per file can cut a slow but answering video's metadata.
11. **(coordinator, R717) A lock asked of a project that is NOT encrypted arms nothing.** `askRunningTurnToEnd` only when the lock has a key to wipe; "The project is locked. Unlock it, then try again." is only ever said of an encrypted project that really was locked.
12. **(coordinator, R721) Bulk Import: a cancel still stores the group already in hand.** The plan's T3 had a cancel refuse `revalidate`'s reads at once; that broke four existing tests and is overruled. A read UNDER WAY when the cancel comes is let go at once; a read that STARTS after the cancel, for the group or item in hand, runs under the stall rule (`stallable`); the project's lock lets go of every read at once.
13. **(coordinator, R722) The consent route joins the closing scope, in T5.** T2's review found that the route that takes a consent document (`apps/library-service/src/routes/fieldwork.ts` ≈ 110) is not inside the service's `whileOpen` / closing scope: a held consent read can hold the service's close for up to 60 s, although the bound table in section 2 says "at once". T5 wraps that route as the drag-and-drop route is wrapped (the library's closing reaches the consent form's reads as a stop, with the existing `LibraryClosedError` answer) and adds the test: the service's close while a consent document's hash is held returns before the read is released; nothing stored.
14. **(coordinator, R724) Three gaps around Bulk Import, found by T3's review, are mended in T3.** (a) The adapters' scans (the folder walk, Zotero desktop, RIS, Calibre) read every file themselves with no stop — section 2 A's "their files are covered by the Bulk Import task" was wrong: their reads go through `abandonable` with the scan's own signal. (b) A resume stops BEFORE the adapter's scan is asked for anything when a read under any of the adapter's roots is outstanding. (c) Each suspend has its own controller, replaced when the service withdraws the suspend, and the source stop is taken per flush from the current one: a withdrawn suspend leaves nothing armed (a copy already in flight keeps the stop it started with until it ends).
15. **(coordinator, R728) Before the service kills itself, it does everything a normal exit does short of the step that hangs.** T5's probe showed that `process.exit` does not end a process with a read stuck in a file thread (Linux, Node 22); the first mend (a bare SIGKILL when an abandoned read is outstanding) left an exiftool child running and lost the log's last lines, because both are handled only by the process's `exit` listeners. Rule: the service runs its `exit` listeners once, then sends itself the SIGKILL; at the FORCED exit it always ends this way; after a clean close with nothing outstanding it ends by `process.exit` as before. What remains: a read that is stuck but was never abandoned can still hang the exit after a clean close until the shell's 95-second kill.
