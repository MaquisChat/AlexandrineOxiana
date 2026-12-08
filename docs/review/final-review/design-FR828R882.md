# FR-828, the point of Ruling R882: a lock removes a job's working copy at once and overwrites it after it has answered

Design paper for the rule of `task-R28-rulings.md` Part 0 (Ruling R928 point 6). Code read in
`/home/user/AlexandrineOxiana/.claude/worktrees/kg-join` (branch `r27-join`, commit 4a42077), read only: nothing was run,
built or changed there. Paths are under `packages/library/src/` unless written in full; line numbers are those of
4a42077. Round 28's pieces were read on their branches without running anything: `fr-833-index-log` (worktree
`.claude/worktrees/fr-821`, head 00db0a4) and `fr-837-overwrite-retry` (worktree `.claude/worktrees/kg-22`, head
2f9b255); their lines are given as `fr-821:` and `kg-22:`. The design of FR-828 point 4 (`design-FR828P4.md`, "P4") is
the base this sits on: a lock first KILLS the transcription's process, then removes the name. Layout as
`design-FR833.md`.

**Verdict in one paragraph.** Inside the lock, between P4's kill and today's removal of the work folder, the engine
walks the folder once and opens every regular file in it through FR-833's guarded open (`openForOverwriteSync`: no link
followed, the file checked is the file opened, link count 1). Then the folder's name goes, as today (`holdPlace`). The
lock answers. The open files now have no name. Once the job's writer has ended (P4's exit; the job's own code; at the
latest the lock's 2-second bound), a small in-memory owner, `lock-overwrites.ts`, writes zeros over each one, to its
full length, asynchronously, then closes it. It writes only into a file that no name reaches (link count 0). A
destruction in that project waits, at most the same 2 seconds, for that project's outstanding overwrites before its
change (which writes the certificate). If any is still running at the bound, the destruction fails before its change,
with the sentence a failed overwrite gives today. The library's close waits for them within the bound. A quit or a
crash leaves blocks without a name, as an unlink does today. The same three steps (open, remove the name, overwrite
after) replace the plain removal in the retry owner's lock end (FR-837), and a new lock listener on a folder a
destruction has set aside closes FR-837's "lock during the first try". Windows keeps today's removal. No new sentence.

---

## A. THE FAULT, AND WHAT HAPPENS TODAY (verified, with lines)

### A.1 The fault in plain words

- In an encrypted project, a running job's work folder `.tmp/worker-<id>` holds plain copies: the DECRYPTED recording
  or document in `in/` (made at `worker-client.ts:719-726`, mode 0600) and, for some jobs, plain results in `out/`
  (`:728-729`). Since round 28 an encrypted project's transcription writes no transcript file; its `in/` copy of the
  recording is still there, and it is the biggest plain copy (an interview: hundreds of MB, a video: gigabytes).
- At the lock, `onLock` (`worker-client.ts:683-688`) calls `holdPlace(tmp)` (`tmp-registry.ts:34-46`): `rmSync`
  recursive, then an empty file in its place. That is an UNLINK. The file's bytes go back to the disk's free blocks
  without being overwritten.
- Who could read what, when: before the lock, anything that reads the user's library folder reads the plain copy by
  its name (as FR-825 says). After the lock answers, nobody reaches it by a name (today's promise, R852). But its bytes
  stay in free blocks until the disk reuses them: a disk-recovery tool, a forensic image, a stolen laptop's disk read
  raw (FileVault off), can find them. If that file is then DESTROYED (after an unlock), the certificate says the file's
  copies were overwritten, and this one was not. That is the point of Ruling R882.
- The same plain unlink at a lock happens in two more places: the FR-837 retry owner's `endAtLock` (`kg-22:
  destroy-jobs.ts:416-435`, `rmSync` of a set-aside folder whose overwrite failed), and Bulk Import's `cleanupAtLock`
  (`import/bulk/run.ts:1029-1035`, the unpacked archive). And one place removes nothing at the lock at all: a folder a
  destruction has set aside while its first overwrite try is still running (`design-FR837R892.md` B8 and H1; the
  job's own `onLock` returns at once because `cut.at` is set, `worker-client.ts:684`). The FR-828 entry (R930) names
  this window: "a lock between a failed destruction and the end of a job that is still running leaves the set-aside
  folder readable until the job ends".

### A.2 Facts with file and line

1. **What the lock does to a working copy today.** `lockProject` (`repo/projects.ts:636-654`) aborts the project's lock
   stop synchronously (`:648`); its listeners run inside that call. The job's listener `onLock`
   (`worker-client.ts:683-688`, registered at `:711` after `privateDir(tmp)` at `:709`) sets `cut.at`, `cut.by = "lock"`
   and calls `holdPlace(tmp)`. `holdPlace` adds the name to `heldTemp`, `rmSync`s the folder (errors swallowed,
   `tmp-registry.ts:36-40`) and writes an empty file `wx` 0600 (`:41-45`). Nothing is opened, nothing overwritten.
2. **The job's end.** `runClaimed`'s `finally` (`worker-client.ts:851-873`): if the worker job was posted and not ended
   (`cut.at && cut.posted && !cut.ended`) the TAIL waits for the worker's word (`:864-865`; `tail` `:969-1020`,
   `releasePlace` at the worker's terminal answer `:1001-1004`); else the folder is removed and the name freed
   (`:866-871`). P4 replaces the tail of a transcription by an EXIT TAIL that waits for the process's exit (P4 D.5.2).
3. **The bound of the lock's answer.** `LOCK_CANCEL_BOUND_MS = 2_000` (`worker-client.ts:261`). The lock route answers
   at once today (`apps/library-service/src/routes/projects.ts:188`, `void state.lockEncryptedNow(...)`, Ruling R386 b).
   P4's stage 3 makes the route await `lockSettled` (exits, then runs settled) within `at + LOCK_CANCEL_BOUND_MS`
   (P4 D.2 step 5, D.5.3).
4. **P4's order at the lock** (P4 D.2 step 1): `cut.at`, `cut.by`; `own.proc?.kill()` (SIGKILL sent); `holdPlace(tmp)`.
   P4 E1 names this design's hook: "`openForOverwriteSync` before `holdPlace` in `onLock`; the overwrite after the exit".
5. **What a destruction waits for today.** `destroyRawLocked` (`retention.ts:356-364`): `beginDestruction` (`:357`), the
   plan, then `endJobsOn(ending, LOCK_CANCEL_BOUND_MS)` (`:426`; `destroy-jobs.ts:219-240`: each covered job stopped,
   waited for at most one bound, two for a polling job, and its set-aside folder shredded when it has ended, `:236`,
   else after its end, `:237`), then the change `destroyProjectAssets` (`:428`), which writes the certificate; then
   `endDestruction` (`:362`; `destroy-jobs.ts:250-270`). A failed overwrite at `:236` throws and the destruction fails
   BEFORE its change. The service turns that plain error into the generic sentence
   (`apps/library-service/src/errors.ts:250`: "Something went wrong. Nothing was changed by this request unless it says
   otherwise."). A destruction knows nothing of a lock's removals.
6. **FR-833's guarded synchronous open and detached overwrite** (`fr-821: fs/shred.ts:112-157`):
   `openForOverwriteSync(path)`: the `failFor` seam, `lstatSync` bigint, a regular file only, `openSync(OVERWRITE_FLAGS)`
   (O_RDWR | O_NOFOLLOW | O_NONBLOCK, `shred.ts:30`), `fstatSync` must be a regular file, the same file
   (`sameFile`, `:53-55`) and `nlink === 1n`, else closed and `undefined`; never throws.
   `overwriteDetachedSync(fd)`: `fstatSync`; `nlink !== 0n` → `false`, nothing written; else zeros in 1 MB chunks over
   the whole size, `fsyncSync`, `true`; does not close. Ruling R928 Part 2 Q1 (b): an overwrite through a held handle
   writes only into a file no name reaches.
7. **FR-851's guard in the base** (`shred.ts:10-22`, `:72-89`): the opened file is the file checked; folders are
   re-checked during a walk; what is NOT closed is listed at `:15-22`.
8. **The retry owner** (`kg-22: destroy-jobs.ts`): `Ends` with `lockStop`, `closed`, `watchClose`, `boundMs` (`:67-76`);
   `leaveAside` registers a lock listener at the FAILURE (`:313-331`); `endAtLock` removes with `rmSync`, synchronously,
   then `settle` (`:416-435`); `endAtClose` and `drainRoot` (`:437-462`) are bounded; `watchClose` registers one close
   drain per library (built in `retention.ts`, `design-FR837R892.md` C).
9. **Plain projects have no lock.** `lockStopOf` gives a stop that never aborts for a plain project
   (`repo/projects.ts:701-716`); `runClaimed` takes a lock stop only with a data key (`worker-client.ts:637`). So every
   case below is an encrypted project.
10. **Node opens files close-on-exec** (libuv adds O_CLOEXEC; knowledge, not read): a descriptor this design holds is
    not inherited by P4's job process or by the long-lived worker. P4's K12 and PP4 check the child's descriptors.

---

## B. THE ATTACKS, and whether each lands on this design

| # | Attack | Outcome |
|---|---|---|
| B1 | **Zero a file that still has a name.** A hard link made to `in/<copy>` before the lock (by the person or a backup tool), or a removal that failed (`holdPlace` swallows `rmSync`'s error, `tmp-registry.ts:38`). | `openForOverwriteSync` refuses a file whose link count is not 1; `overwriteDetached` writes only when the count is 0 at the write. A file that keeps a name is never written. **Fails.** (The second name keeps its bytes: it is someone's own copy.) |
| B2 | **A link swapped in under the work folder** (a symbolic link `out/x → ~/thesis.docx`). | The walk uses `lstatSync` and never descends a link; the open is O_NOFOLLOW and checks identity; and the thesis keeps its name, so nothing is written even if it were opened. **Fails.** |
| B3 | **The writer still writes after the zeros.** A worker job's child (ffmpeg, ocrmypdf) or a Node write already queued keeps writing into the nameless file after the fill: plain bytes land in it again. | The fill starts only when the writer has ended: P4's exit for a transcription; the job's `finally` for code of the engine; the worker's terminal answer for an HTTP job. **Fails while the writer ends within the bound.** At the bound the fill runs anyway (a writer the kernel or the worker never lets go): what it writes after lands in a nameless file and is freed with its bytes when it closes, which is today's state. **Lands narrowly, named (H3).** |
| B4 | **A big file breaks the lock's bound.** A 4 GB decrypted video zeroed inside `lockProject`. | Nothing is written inside the lock: the lock only walks, opens and unlinks (cost per FILE, not per byte; an unlink of an open file only drops a name). The fill is asynchronous after the answer, in 1 MB writes through the thread pool. **Fails** (PP-C measures the synchronous part). |
| B5 | **The fill blocks the service.** A synchronous `overwriteDetachedSync` of 4 GB would freeze every screen for seconds. | The fill uses an asynchronous twin (C.1). **Fails.** |
| B6 | **Too many descriptors.** A folder with thousands of files (a download with many pages and thumbnails), or many locks at once, runs out of descriptors and breaks the index, the worker's pipes, a store. | Caps: at most 64 held per folder and 512 in the process; files beyond the cap are unlinked plainly, as today, and counted. **Lands as a bound, named (H4).** PP-B reads the real limit on the Mac. |
| B7 | **A destruction writes its certificate while a lock's fill still runs.** Lock, unlock, destroy within seconds, with a 4 GB copy being zeroed. | The destruction awaits `overwritesSettled(root, project)` before its change, at most the bound; still running → it fails before its change with today's sentence. **Fails.** |
| B8 | **A destruction blocked for ever.** A fill that never ends (a disk gone; a write that hangs) holds every destruction in the project. | A fill that throws ends the entry (closed, counted as failed). A hung write on a dead disk: the destruction fails each time until the fill returns or the process ends; the library is unusable on that disk anyway. **Lands only with a hung disk; named (H6).** |
| B9 | **A destruction in ANOTHER project waits.** | The wait is per library root and project id. **Fails** (test W8). |
| B10 | **A descriptor leaks.** A fill that throws before the close; a close of the library before the fill; a seam. | Every fd is closed in a `finally` of the fill; an entry never starts twice; a process-wide count is exposed to tests. **Fails** (W13). |
| B11 | **The lock answers later because of the fill.** A builder puts the fill inside P4's `settled` promise or inside `lockSettled`. | The fill is NOT part of a run's settle; P4's route never awaits it. **Fails if built as written**; pinned by W5b. |
| B12 | **The descriptor reaches a child.** The held fd is inherited by P4's job process or the worker, which keeps the plain bytes reachable. | Close-on-exec (A.2.10). **Fails, not shown on a Mac**; W14 checks on Linux. |
| B13 | **Linux `/proc/<pid>/fd`.** A program of the same user opens `/proc/<service>/fd/N` and reads the nameless file until the fill ends. | Today the same holds for the worker's own open handles until its job ends. This design adds the seconds of the fill and then zeroes. Same user only, Linux only (the Mac has no such path to another process's files). **Lands narrowly, named (H5).** |
| B14 | **A crash between the answer and the end of the fill.** | Nameless blocks, partly zeroed; freed at the crash. Nothing at the next start (no name). Ruled acceptable (Part 0 point 4). **Named (H1).** |
| B15 | **The quit with a fill running.** | The close waits within the bound (C.4); then the process ends: as a crash for what is left. **Named (H1).** |
| B16 | **Lock, unlock and a rerun of the job at once.** The rerun makes a new `worker-<id>` under the same name while the old copy is being zeroed. | The old files have no name; the new folder has new inodes; the fill writes only through its own descriptors. The rerun waits for `heldTemp` as today (`worker-client.ts:566`). **Fails.** |
| B17 | **A lock during a destruction's first overwrite try** (FR-837 B8). Today the set-aside folder stays readable by its name after the lock answers, until that try ends. | New listener at the set-aside (C.5.2): open, remove the name, fill after the job has ended. The try in flight meets ENOENT and stops quietly (`shred.ts:137`). **Fails.** |
| B18 | **The retry owner's lock end** (`kg-22: endAtLock`, plain `rmSync`). | Becomes open, remove, fill (C.5.1). **Fails.** A file the owner could not overwrite (a 0444 file) is refused by the open too and is unlinked plainly, as the owner's last step does today (FR-837 H2). |
| B19 | **Windows.** Removing the name of a file Node holds open fails or is deferred; the lock's promise would break. | On Windows nothing is opened (today's removal). **Fails; the Windows half is listed** (Part 0 point 5). |
| B20 | **A copy-on-write disk (APFS) or an SSD.** Zeros may land in new blocks; on a nearly full disk the fill can fail with ENOSPC. | Best effort, as `shred.ts:6-8` and the certificate already say; ENOSPC ends that file's fill (counted failed). **Not closable in software (H2).** |
| B21 | **A test that passes for the wrong reason.** A held read descriptor reads zeros because the file was truncated, not overwritten. | Every "reads zeros" check also asserts the size read through the held descriptor is above 0 (as FR-833's tests). |

---

## C. THE DESIGN, step by step, file by file

### C.0 The time line of one lock (encrypted project, one transcription running)

| Step | Where | What |
|---|---|---|
| 1 | route, `lockProject` | the lock stop is aborted (`repo/projects.ts:648`); `onLock` runs synchronously |
| 2 | `onLock` | `cut.at`, `cut.by = "lock"` (unchanged) |
| 3 | `onLock` | P4: `ownRef.proc?.kill()` (SIGKILL sent) |
| 4 | `onLock` NEW | `held = holdForOverwriteSync(tmp)`: the walk and the guarded opens (C.1) |
| 5 | `onLock` | `holdPlace(tmp)` (unchanged): every name under `tmp` removed, the empty file in its place |
| 6 | `onLock` NEW | `own = lockOverwrites.add({ root, projectId, held, startBy: cut.at + LOCK_CANCEL_BOUND_MS, watchClose })` |
| 7 | `lockAtOnce` | the key wiped (unchanged) |
| 8 | route | P4 stage 3: awaits exits and settles within the bound, NOT the fill; answers |
| 9 | `runClaimed` | after P4's exit (or the job's own `finally`, or the tail's terminal answer): `own.writerEnded()` |
| 10 | `lock-overwrites.ts` | the fill starts at `min(writerEnded, startBy)`: for each held fd, `overwriteDetached(fd)`, then close |
| 11 | entry ends | removed from the registry; its waiters (a destruction, a close) are released |

**When the lock answers:** no name reaches any plain file of the folder (as today). The bytes are still on the disk
under open descriptors of the service only, and are being or will be zeroed.

### C.1 `fs/shred.ts` (on top of FR-833's synchronous twins, which this design reuses)

- **`export function holdTreeForOverwriteSync(path: string, cap: number): { fds: number[]; plain: number }`.**
  Synchronous; never throws. `process.platform === "win32"` → `{ fds: [], plain: 0 }` (nothing opened, B19).
  `lstatSync(path, { bigint: true, throwIfNoEntry: false })`; not a folder → as one file below. A folder: `readdirSync`,
  for each entry in order, `lstatSync`; a folder → recurse (depth at most 16; deeper → not walked, its files counted in
  `plain`); a regular file → if `fds.length < cap`, `openForOverwriteSync(child)` (FR-833: identity, link count 1);
  a descriptor → pushed; refused or over the cap → `plain++`; anything else (a link, a FIFO, a socket) → skipped (the
  removal takes it as a link, as `rmSync` does today). No `folderStill` re-check is needed for JavaScript (one
  synchronous run); another program's swap is the class of `shred.ts:15-22`, and the link-count rule at the WRITE
  guards it (B2).
- **`export async function overwriteDetached(fd: number): Promise<boolean>`** (the asynchronous twin of
  `overwriteDetachedSync`): `fstat` bigint through the callback API (`promisify(fs.fstat)`); `nlink !== 0n` → `false`,
  nothing written; else zeros in 1 MB chunks over the size found NOW (`promisify(fs.write)`), then `fsync`; `true`. Does
  not close. An I/O error is thrown (the caller catches). Reason for the twin: FR-833's sync form is for a log of a few
  MB inside one synchronous SQLite step; a decrypted recording can be gigabytes (B5).
- Module comment: one sentence: a lock opens a work folder's files before it removes their names and zeroes them after
  it has answered (FR-828, Ruling R882); only a file no name reaches is written.

### C.2 `lock-overwrites.ts` (new; process-wide, in memory, as `heldTemp`)

- `export const LOCK_HOLD_CAP_PER_FOLDER = 64; export const LOCK_HOLD_CAP_TOTAL = 512;` (question c).
- `interface Entry { root: string; projectId: string; fds: number[]; plain: number; startBy: number; started: boolean;
  done: Promise<void>; resolveDone(): void; timer?: Timeout; failed: number }`; `const entries = new Set<Entry>();`
  `let heldNow = 0` (open descriptors held by entries).
- `export function holdForOverwriteSync(path): { fds; plain }` = `holdTreeForOverwriteSync(path, min(PER_FOLDER, TOTAL -
  heldNow))`, then `heldNow += fds.length`. Synchronous; never throws.
- `export function add(o: { root; projectId; held; startBy; watchClose? }): { writerEnded(): void }`. No fds → a no-op
  handle (nothing registered). Else: the entry is added; `timer = setTimeout(start, max(0, startBy - Date.now()))`,
  `unref()`; `o.watchClose?.(() => drain(o.root))` (one drain per library, the caller's `WeakSet`, as FR-837's
  `watchClose`). Returns `{ writerEnded: () => start(entry) }`.
- `start(e)`: once (`started`); clears the timer; `void fill(e)`.
- `fill(e)`: for each fd in order: `try { if (!(await overwriteDetached(fd))) e.failed++ } catch { e.failed++ } finally
  { close(fd) (callback API, errors swallowed); heldNow-- }`. Then `entries.delete(e)`, `resolveDone()`. Never rejects.
  One file after another (no disk thrash); entries run side by side.
- `export function overwritesSettled(root, projectId, untilMs): Promise<{ pending: number }>`: the `done` of every entry
  of that root and project, raced with `untilMs - Date.now()`; `pending` = how many are still in `entries` then. Never
  rejects. An entry not yet started at that moment (its writer not ended, its `startBy` not reached) counts as pending.
- `function drain(root): Promise<void>`: every entry of that root: `start(e)` (the close does not wait for a writer any
  more: the close itself has ended the jobs, P4 D.3), then `within(done, LOCK_CANCEL_BOUND_MS)`. Never rejects. What is
  not done by then goes on in the background (question e).
- Test seams (NODE_ENV "test" only): `lockOverwriteSeams.beforeFill?: (fd) => Promise<void>` (holds a fill),
  `heldCount(): number`, `pendingFor(root, projectId): number`.
- Imports only `fs/shred.ts`; no library handle (the caller passes `watchClose`).

### C.3 `worker-client.ts`

- `runClaimed`: beside `cut`, `let lockOwn: { writerEnded(): void } | undefined;`.
- `onLock` (`:683-688`, with P4's kill), in this order:
  `if (cut.at) return; cut.at = Date.now(); cut.by = "lock"; ownRef.proc?.kill();`
  `const held = holdForOverwriteSync(tmp);` `holdPlace(tmp);`
  `lockOwn = lockOverwrites.add({ root, projectId, held, startBy: cut.at + LOCK_CANCEL_BOUND_MS, watchClose: this.watchClose });`
  Every new step in its own `try` (a listener that throws is an uncaught exception, as FR-837 B7 notes); the opens never
  throw by construction.
- **Where the writer has ended** (`writerEnded`, each idempotent through `start`'s once):
  - the `finally` (`:851-873`), in the branch that removes the folder (`:866-871`: nothing outside the engine still
    writes): `lockOwn?.writerEnded()`;
  - P4's exit tail (`proc.exited.then(...)`, P4 D.5.2) and P4's `runOwnProcess` step 9 after `await proc.exited`;
  - the HTTP tail's terminal answer (`:1001-1004`, beside `releasePlace(tmp)`): `cut.lockOwn?.writerEnded()` (the
    handle carried on `cut`, which the tail already receives).
  - A tail that ends without a word (the worker gone, `:981`, `:1010`): nothing; the entry starts at its `startBy`.
- `this.watchClose`: one `onClose(repoLibrary(this.repo), { drain, holdsTurn: () => false })` per library (a
  `WeakSet<Library>` in the client), the same shape as FR-837's `retention.ts` `watchClose`.
- Unchanged: `holdPlace`, `releasePlace`, `heldTemp`, the journal, the re-offers, the tail's timing, P4's
  `processesEnded`/`settledFor` (they never include a fill, B11).

### C.4 `retention.ts` (the destruction waits)

- In `destroyRawPlanned`, right after `await endJobsOn(ending, LOCK_CANCEL_BOUND_MS)` (`:426`) and before the seam and
  the change (`:427-428`):
  `const { pending } = await overwritesSettled(root, projectId, Date.now() + LOCK_CANCEL_BOUND_MS);`
  `if (pending > 0) throw new Error("a working copy of this project is still being overwritten");`
  An internal text (never shown: `errors.ts:250` gives the generic sentence for any unknown error, exactly as a failed
  overwrite at `destroy-jobs.ts:236` does today). Thrown before the change: nothing changed, no certificate, no audit
  entry; `endDestruction(ending, false, ...)` tells the cut jobs as for any failure. The builder checks that the
  attempt loop (`attemptOnce`, FR-832) does not take this error for a stale plan (it should propagate).
- One wait per attempt. A plain project has no entries: the wait returns at once.
- The close of the library: no change here; the drain is registered by the worker client and the retry owner.

### C.5 `destroy-jobs.ts` (needs `fr-837-overwrite-retry` joined)

#### C.5.1 The retry owner's lock end (`kg-22: endAtLock`, `:416-435`)
- `if (sameId(idOf(e.path), e.id)) rmSync(...)` becomes:
  `if (sameId(idOf(e.path), e.id)) { const held = holdForOverwriteSync(e.path); rmSync(e.path, { recursive: true, force: true });`
  `lockOverwrites.add({ root: e.root, projectId: e.projectId, held, startBy: Date.now(), watchClose: e.ends?.watchClose })`
  `.writerEnded(); }`
  The owner has no writer (its first try ran after the job had ended, R891 1); a try in flight writes zeros by name
  into files that are then nameless: harmless. `LeftAside` gains `projectId` (from `j.ended.projectId`).

#### C.5.2 A lock listener at the SET-ASIDE (closes FR-837 B8/H1 and R930's case)
- Where a folder is recorded as set aside (`JobHandle.setAside`, `kg-22` beside `asideId`; and `endJobsOn` after
  `setAsideAndHold` for a queue folder, `destroy-jobs.ts:230`): when `j.ended?.ends?.lockStop` exists (the destruction's
  project is encrypted), add a `{ once: true }` listener `asideAtLock(j)`, removed when `destroyAside` begins its first
  try's `finally` or the owner takes the folder (the owner's own listener then covers it).
- `asideAtLock(j)`, synchronous, never throws: `const aside = j.aside; if (!aside || !sameId(idOf(aside), j.asideId))
  return; j.aside = undefined;` (so a `destroyAside` not yet begun finds nothing and only marks shredded)
  `const held = holdForOverwriteSync(aside); rmSync(aside, recursive, force); placeHolder` only if it was in place;
  `lockOverwrites.add({ ..., startBy: Date.now() + boundMs })` and `j.done.then(() => own.writerEnded())` (the job may
  still write: R891 1, never under running work, and at most the bound).
- A `destroyAside` already in flight: its walk meets ENOENT at `folderStill` and returns quietly (`shred.ts:137`); its
  open handle on the current file keeps writing zeros into a nameless file. The destruction then, if it is still before
  its change, meets C.4's wait (and normally the lock makes its change fail anyway: A.2 does not show whether a locked
  project's change is refused, PP-E).
- `in place` folders (the rename failed): the name `worker-<id>` is held; `asideAtLock` removes the folder and puts the
  empty file back, as `holdPlace` does.

### C.6 Unchanged on purpose

`tmp-registry.ts` (`holdPlace`, `releasePlace`), `repo/projects.ts` (`lockProject`), `repo/destroy.ts`, the certificate
and its notice, the audit entry, the journal, `import/bulk/run.ts` (question b), `capture/*`, `import/ocr.ts`,
`import/proxies.ts`, `transcript-segments.ts` (their folders hold SEALED files in an encrypted project, or are removed by
the worker job's own folder), the media worker, every screen and sentence.

---

## D. WHAT EACH BAD MOMENT DOES

| Moment | End state |
|---|---|
| Lock, writer ends at once (P4's normal case) | names gone in the lock; fill starts at the exit; done in milliseconds for small files, seconds for a large recording |
| Lock, HTTP job whose worker never answers | fill starts at `cut.at + 2 s`; what the worker writes later lands in a nameless file (H3) |
| Lock with more files than the cap | the first 64 held and zeroed; the rest unlinked plainly, as today (H4) |
| A file with a second name | not opened; its name under `tmp` removed; the other name keeps its bytes (B1) |
| A file that cannot be opened for writing (0444) | not opened; unlinked plainly (as the FR-837 owner's last step) |
| The fill fails (EIO, ENOSPC) | that file's fd closed; counted failed; the others go on; freed with its bytes (H2) |
| Unlock, then a destruction while a fill runs | the destruction waits at most 2 s; done → it goes on; not done → it fails before its change with today's generic sentence; a second try a moment later succeeds |
| A destruction in another project | does not wait |
| The library's close with a fill running | the drain starts any entry not yet started and waits at most 2 s; the rest goes on in the background while the process lives |
| The app's quit | the close's bounded wait, then the process ends: what is not zeroed is freed with its bytes (H1) |
| A crash between the answer and the end of the fill | the same (Part 0 point 4); nothing has a name, the next start finds nothing |
| The library moved after the lock | the nameless files are not part of any folder: not copied, not moved; the fill goes on through its descriptors |
| An external disk ejected right after | the system may say the disk is in use until the fill ends (question for the owner 2) |
| A lock during the retry owner's wait | C.5.1 |
| A lock during a destruction's first try | C.5.2 |
| Windows | today's removal; nothing opened (Windows stage) |

---

## E. PRESS POINTS (probes before the build; each a STOP point)

- **PP-A (the whole design rests on it), Linux AND the Mac (APFS, and an exFAT external disk if the runner has one).**
  A `node -e` script: write a 64 MB file of a known pattern; open it twice (`openSync` O_RDWR, and a read descriptor);
  `unlinkSync` it; `fstatSync(fd).nlink` must read `0`; write zeros through the first fd, `fsyncSync`; read through the
  second: size 64 MB, all zeros. **If `nlink` is not 0 after the unlink on APFS, or the read does not see the zeros:
  STOP**; no workaround of the builder's own (the link-count rule would write nothing).
- **PP-B (Mac, the packaged service).** The soft limit of open descriptors the library service runs with (a spawned
  `/bin/sh -c 'ulimit -n'` from inside the service inherits it). Node is believed to raise it to the hard limit at
  start (knowledge, not read). **If it is below 2 048:** the caps of C.2 become a question to the coordinator before the
  build (64/512 would be a quarter of a 256 limit).
- **PP-C (Mac).** The synchronous part of one lock: walk, opens and `rmSync` of a work folder with a 2 GB `in/` copy and
  20 files in `out/`, and of one with 500 small files: times printed. **Above 100 ms:** report; the cap per folder is
  lowered to what fits 50 ms.
- **PP-D (Mac).** The asynchronous fill of a 2 GB nameless file on APFS: the time, and the service's event-loop delay
  during it (a 5 ms interval timer). Also on a disk with less free space than the file (ENOSPC expected or not on APFS).
  Numbers recorded; **a fill above 30 s for 2 GB** becomes question f.
- **PP-E (read and one small test, development machine).** Whether a destruction can START or reach its change while
  its encrypted project is locked (expected: refused, `ProjectLockedError`, because the change seals with the key).
  The design is right either way; the probe says whether C.4's wait is reachable only after an unlock (then the window
  is "lock, unlock, destroy within the fill time").
- **PP-F (with P4 built).** P4's `onLock` exists with the kill before `holdPlace`, and P4's route does not await
  anything this design adds. If P4 is not built when this is, the HTTP path alone is built (C.3 works with the tail).

---

## F. TESTS FIRST (each written and seen to fail before the code)

New file `packages/library/src/fr828-lock-overwrite.test.ts`; harness from `fr825-worker-lock.test.ts` (`plainFiles`,
`journal`, `until`, `heldTemp`) and P4's stand-ins. "Held" = a READ descriptor the test opens on a file under the work
folder before the lock, closed in `afterEach`. "Reads zeros" = `fstatSync(fd).size > 0` and every byte read over that
size is 0 (B21). Linux runs them; on Windows the file is skipped by name.

| # | Name | Exact assertion | Catches |
|---|---|---|---|
| W1 | a lock leaves no name and zeroes the decrypted copy after it answers | encrypted project, held job; held fd on `in/<copy>`; `lockProject` returns: synchronously no name under the library holds the marker (`plainFiles` `[]`), `tmp` is an empty file; then `await overwritesSettled(..., +5000)` → `pending` 0 and the held fd reads zeros | no open before `holdPlace` (reads the marker) |
| W1b | the opens happen inside `lockProject` | `vi.spyOn` on `holdTreeForOverwriteSync` records a call before `lockProject` returns; and the order of calls is kill, hold, `holdPlace` | the hold moved after the route, or after `holdPlace` (opens nothing: names gone) |
| W2 | a file with a second name is never written | `linkSync(in/<copy>, outside)` before the lock: after settle, `outside` reads the marker; `in/` name gone | the `nlink` check at the open or at the write |
| W3 | a link under the folder is not followed | `out/x` a symbolic link to an outside file: outside bytes unchanged after settle | `lstat` replaced by `stat` in the walk |
| W4 | the fill waits for the writer | P4 fake launcher whose `exited` resolves 300 ms after the kill: the seam `beforeFill` is first called at or after the exit | the fill started in `onLock` |
| W4b | a writer that never ends: the fill at the bound | fake never exits: `beforeFill` first called between 1 800 and 2 400 ms after `lockProject`; held fd reads zeros | no `startBy` timer |
| W4c | an HTTP job: the fill at the worker's terminal answer | HTTP stand-in answers `cancelled` 300 ms after the cancel: fill starts after it, before the bound | `writerEnded` missing in the tail |
| W5 | a large copy does not hold the lock | 64 MB `in/` copy: the synchronous `lockProject` call takes under 100 ms; during the fill an interval timer's largest delay stays under 100 ms; held fd reads zeros | a synchronous fill (`overwriteDetachedSync`) |
| W5b | the lock's answer does not wait for the fill | service level (`fr825-service-lock.test.ts`): `beforeFill` holds for ever; the lock route answers within the P4 bound | the fill put into `settled` / `lockSettled` (B11) |
| W6 | a destruction waits for the project's fills | `beforeFill` holds; unlock; `destroyRaw` of another file of the project starts; the fill is released at 500 ms: the certificate file's `birthtime`/write is after the release (order recorded by seams), the destruction succeeds | no wait in `retention.ts` |
| W7 | a destruction at the bound fails before its change | `beforeFill` holds for ever: `destroyRaw` rejects within 2 000 + 1 000 ms; no certificate file; the asset not destroyed; no `retention.destroy` audit entry; the service maps it to `INTERNAL` with the generic sentence; release the fill, destroy again: succeeds | throwing after the change; a wait without a bound |
| W8 | another project's fills do not hold a destruction | project B's fill held: a destruction in A returns in under 1 s | a wait over every entry |
| W9 | the close waits within the bound and the fill goes on | `beforeFill` holds; `lib.close()` resolves in under 2 000 + 500 ms; then release: the held fd reads zeros; `heldCount()` back to 0 | no drain; a close that cuts the fill |
| W10 | the retry owner's lock end zeroes (needs `fr-837-overwrite-retry`) | `failFor` once; the owner holds the folder; held fd on one of its files; `lockProject`: the set-aside name is gone synchronously; after settle the held fd reads zeros | `endAtLock` back to a plain `rmSync` |
| W11 | a lock during a destruction's first try | the first try held by a seam at `folderStill` of the set-aside folder; `lockProject`: synchronously no name under `.tmp` holds the marker; the job ends; after settle the held fd reads zeros; the try ends without throwing | no listener at the set-aside |
| W12 | the cap | test caps 8 per folder: a folder of 20 files: after the lock all 20 names gone; exactly 8 held fds zeroed (the others read their bytes through their held fds: the known bound) | the cap ignored (`heldCount` above 8) or the walk stopping at the cap without removing |
| W13 | no descriptor leaks | Linux: count of `/proc/self/fd` before; lock with a fill that throws (seam) on the second file: after settle the count is back to the count before; `failed` 1 and the third file still zeroed | a missing `finally` close; stopping at the first failure |
| W14 | a held fd is not inherited | Linux: during a held fill, a child spawned by the test (as P4's launcher spawns) lists only 0, 1, 2 | a descriptor opened without close-on-exec |
| W15 | a plain project is untouched | plain project job, no lock stop: `holdTreeForOverwriteSync` never called; `pendingFor` 0 | the hold made for every project |
| W16 | Windows keeps today's removal | `process.platform` stubbed `win32` for the call: `holdTreeForOverwriteSync` returns no fd and the folder is removed as today | the platform branch |

Unit tests in `fs/fr851-overwrite-opens-what-was-checked.test.ts` (beside FR-833's H6): `overwriteDetached` writes
nothing while a name reaches the file; writes the size found at the write (a file grown after the open); throws an I/O
error out (a seam). `holdTreeForOverwriteSync` refuses a FIFO without hanging, a second name, a swapped file (FR-833's
`failFor`), and stops descending at depth 16.

Existing tests: `fr825-worker-lock.test.ts`, `fr834-*.test.ts`, `fr837-*.test.ts` are not edited; their
"nothing plain after the lock" assertions hold. FR-837's R6 (`kg-22`) keeps its meaning (the folder gone at once).

## G. MUTATIONS (each alone; each must fail a test by assertion)

| # | Mutation | Caught by |
|---|---|---|
| M1 | no hold in `onLock` | W1 |
| M2 | the hold after `holdPlace` | W1, W1b |
| M3 | `nlink` check removed at the open, or at the write | W2 |
| M4 | the walk follows links | W3 |
| M5 | the fill started in `onLock` | W4 |
| M6 | no `startBy` timer | W4b |
| M7 | no `writerEnded` in the HTTP tail | W4c (it still starts at the bound: W4c asserts "before the bound") |
| M8 | the synchronous fill | W5 |
| M9 | the fill inside P4's settle | W5b |
| M10 | no wait in `retention.ts` | W6 |
| M11 | the wait after the change, or unbounded | W7 |
| M12 | the wait over every project | W8 |
| M13 | no close drain, or a drain that closes the fds | W9 |
| M14 | the owner's `endAtLock` back to `rmSync` | W10 |
| M15 | no set-aside listener | W11 |
| M16 | the caps ignored | W12 |
| M17 | no `finally` close; the fill stops at its first failure | W13 |
| M18 | the hold for a plain project | W15 |
| M19 | no Windows branch | W16 |

---

## H. WHAT THIS DOES NOT COVER (to be listed)

1. **A crash or a quit between the lock's answer and the end of the fill** leaves blocks without a name, partly
   zeroed (Part 0 point 4). Nothing at the next start can reach them.
2. **Copy-on-write disks, snapshots, SSD wear levelling** (APFS, the Mac's own disk): zeros may land elsewhere; a
   nearly full APFS disk may refuse the fill. Best effort, as `shred.ts:6-8` and the certificate say.
3. **A writer that is still alive at the bound** (an HTTP worker job whose worker never answers; a process the kernel
   holds): the fill runs at the bound; what it writes after lands in a nameless file and is freed with its bytes.
4. **More files than the caps**: the rest are unlinked plainly, as today.
5. **Linux `/proc/<pid>/fd`**: a program of the same user can read a held nameless file until it is zeroed (today it can
   read the worker's own open copy the same way).
6. **A fill that hangs on a dead disk** holds that project's destructions (each fails at the bound) until it returns
   or the process ends.
7. **Bulk Import's unpacked archive at a lock** (`import/bulk/run.ts:1029-1035`): still a plain unlink (question b).
8. **A link capture's own folder** (`capture-<id>`) and the other work folders the lock does not remove inside
   `lockProject`: not touched here (not checked whether any holds plain bytes after a lock in build 27).
9. **The certificate already written** when a lock's fill starts AFTER the change (a lock arriving after a
   destruction's change, during `endDestruction`): the order of R891 1 and R892 3 (overwrites after the change) stays;
   C.4's wait covers only fills that started before the change.
10. **Freed blocks of earlier builds' unlinks**: out of reach.
11. **Windows** (Part 0 point 5): nothing is opened; today's removal. The Windows stage must order "kill, wait for the
    exit, then open and remove" (P4 D.9) and decide how a held handle and a name's removal go together there.
12. **A file that cannot be opened for writing** (0444, an immutable flag): unlinked plainly.

---

## I. STAGES, COMMITS, SIZE

| Stage | What | Commits | Ships alone? |
|---|---|---|---|
| 0 | PP-A to PP-F. A STOP point. | none (a report) | — |
| 1 | `fs/shred.ts` (`holdTreeForOverwriteSync`, `overwriteDetached`) and `lock-overwrites.ts`, with their unit tests | 1 | yes (unused) |
| 2 | `worker-client.ts`: the hold in `onLock`, `writerEnded` in the three places, `watchClose`; W1-W5b, W9, W12-W16 | 1 | yes: the lock's promise unchanged, the copy now zeroed after |
| 3 | `retention.ts`: the destruction's wait; W6-W8 | 1 | yes (with stage 2) |
| 4 | `destroy-jobs.ts` C.5.1 (the owner's lock end); W10 | 1, its own | only with `fr-837-overwrite-retry` joined |
| 5 | `destroy-jobs.ts` C.5.2 (the set-aside listener); W11 | 1, its own | yes |

Base: a join that holds `fr-833-index-log` (the guarded synchronous open), `fr-837-overwrite-retry` and P4's stage 2
(the kill in `onLock`, the exit). Join risk: `worker-client.ts` (P4, `fr-825-transcript-memory`, `r28-small-engine`)
and `destroy-jobs.ts` (`fr-837-overwrite-retry`).

**Size.** Product about 260 lines in 5 files (`shred.ts` 60, `lock-overwrites.ts` 120, `worker-client.ts` 25,
`retention.ts` 5, `destroy-jobs.ts` 50). Tests about 1 000 lines (21 tests and the unit tests). Agent work: half a day
of probes (PP-A, PP-B, PP-C and PP-D need the Mac runner); two days of building; two days for the full process (fresh
adversarial review with mutations, fresh fixer, second look). About a week with the wait for the Mac.

---

## J. WHERE AN ADVERSARIAL REVIEWER SHOULD ATTACK FIRST

1. **Every write goes only into a file with no name**: the `nlink` check at the open AND at the write; a link made
   between the two; a failed `rmSync` (a read-only subfolder, FR-828 point 3) leaving names, and nothing then written.
2. **The fill never starts under a living writer before the bound**: the three `writerEnded` calls; a job that ends
   by another path (a destruction after the lock, a close, a spawn failure under P4) and whether its entry still starts
   (at `startBy` at the latest).
3. **The lock's answer**: nothing of this design is awaited by `lockProject`, by P4's `settledFor`, or by the route.
4. **The destruction's wait**: placed before the change on every attempt; never over another project; bounded; the
   error not taken for a stale plan by the attempt loop.
5. **Descriptors**: the caps, every close, a close of the library during a fill, close-on-exec, the count after a
   thousand locks in a loop.
6. **C.5.2's race with a `destroyAside` in flight**: two owners of one folder; the memo `j.shred`; `j.aside` cleared;
   a folder in place; a listener that is never removed (a lock long after the destruction).
7. **The tests' honesty**: W1 fails on today's code by its zeros check; W5 measures the event loop, not only the result.

---

## K. QUESTIONS FOR THE COORDINATOR

- **a. When the fill starts.** (a) when the job's writer has ended, at the latest at the lock's bound (this design);
  (b) at once after the answer (Part 0's words read literally), so a writer still alive may write plain bytes again
  into the zeroed file. **Recommendation (a):** it is R891's rule ("never overwritten under work that still runs"), and
  with P4 the writer is normally dead before the answer, so (a) costs nothing.
- **b. Bulk Import's unpacked archive at a lock** (`run.ts:1029-1035`). (a) not here: a new list entry (an unpacking in
  flight may still write, R852 7; a batch can hold thousands of files and gigabytes, beyond the caps); (b) here, with
  the same caps. **Recommendation (a).**
- **c. The caps.** (a) 64 per folder, 512 in the process (a worker job's folder holds a handful of files); (b) no cap.
  **Recommendation (a)**, changed only by PP-B's number.
- **d. A file whose fill fails** (EIO, ENOSPC). (a) counted, its descriptor closed, nothing told, the destruction not
  refused for it (as R928 Part 3 Q2 and Q3 for the retry owner's end); (b) tried again after 2, 10 and 60 seconds while
  the descriptor is held; (c) the destruction refused while any such failure is recorded. **Recommendation (a):** a
  nameless file cannot be found again by anyone; (c) would block a destruction for ever on a copy-on-write disk that is
  full.
- **e. The library's close with a fill still running after its bounded wait.** (a) the fill goes on in the background
  while the process lives (an external disk may be "in use" for those seconds); (b) the close closes the descriptors
  (blocks freed unzeroed at once). **Recommendation (a):** the overwrite is the point; the delay is seconds.
- **f. The destruction's bound.** (a) 2 s, as ruled ("the same bound"), so a large fill can make a destruction right
  after a lock and an unlock fail once with the generic sentence; (b) a longer bound only for this wait (for example
  30 s). **Recommendation (a)**, revisited if PP-D shows fills of tens of seconds; also asked of the owner (1).
- **g. C.5.2, the listener at the set-aside.** (a) built here, its own commit (it closes FR-837 H1 and the window R930
  added to FR-828); (b) listed. **Recommendation (a):** Ruling R928 Q7 held it back only for this rule.
- **h. The relayed owner message** "B, yes, b show as destroyed, but give an option to remove it by right clicking"
  belongs to FR-828 point 4 (the "yes", R931) and FR-846; this paper does not touch it. No question.

## L. QUESTIONS FOR THE OWNER (plain words)

- **FOR THE OWNER, 1. A destruction right after a lock.** When you lock a project while a recording of it is being
  worked on, the app now erases the temporary copy of that recording after the lock (it can take a few seconds for a
  long video). If, within those seconds, you unlock the project and destroy a file in it, the destruction would stop
  and show the message you already know, "Something went wrong. Nothing was changed by this request unless it says
  otherwise.", and work if you try again a moment later.
  (a) accept that (it needs a lock, an unlock and a destruction within a few seconds);
  (b) let the destruction wait longer (up to half a minute) for the erasing to finish, without a message.
  **Recommendation (a)**, unless the measurement on a Mac shows the erasing often takes more than a few seconds.
- **FOR THE OWNER, 2. An external disk right after a lock or a close.** For those few seconds of erasing, the Mac may
  say the disk is in use if you eject it. (a) accept; (b) the app gives up the erasing when the library is closed, and
  the copy's bytes are left on the disk unerased, as today. **Recommendation (a).**

## M. SENTENCES FOR THE OWNER

None. No word, label, menu item or sentence a person sees is new or changed. The only sentence a person can meet
through this design is the existing one (`apps/library-service/src/errors.ts:250`), in the new situation of question 1.
The internal error text of C.4 is never shown.

---

## N. WHAT I DID NOT CHECK

- I ran nothing. Every timing and limit is unmeasured (PP-A to PP-D).
- That `fstat` gives a link count of 0 for an unlinked open file on APFS and exFAT, and that zeros written through it
  are what a second descriptor reads (PP-A). Linux behaviour is from knowledge and FR-833's tests, not run here.
- That Node raises the soft descriptor limit at start, and that libuv opens with close-on-exec (PP-B, W14).
- Whether a destruction can reach its change while its encrypted project is locked (PP-E), and whether the FR-832
  attempt loop lets a plain error through (C.4).
- P4 and round 28's code as built: P4 is a paper; `fr-825-transcript-memory`, `r28-small-engine` and the fix commits of
  `fr-833-index-log` and `fr-837-overwrite-retry` after the heads read (00db0a4, 2f9b255; e.g. R930's M1 mend of
  `endAtLock`) were not read.
- Whether a link capture's `capture-<id>` folder, the OCR and viewing-copy queues' folders and the transcript edit's
  folder hold plain bytes after a lock of an encrypted project in build 27 (read only far enough to see that they hold
  sealed files or go through the worker job's own folder; not proved).
- `apps/library-service/src/state.ts`'s close order beyond the lines P4 cites; the shell's behaviour after a crash.
- Windows in every respect.
