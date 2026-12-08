# FR-837 (R892): a set-aside folder whose overwrite fails is tried again and ends in a known state (design)

With it, tests only: FR-834 S13 and S14, and FR-832's three test gaps.

I read the code in `/home/user/AlexandrineOxiana/.claude/worktrees/kg-join` at 4a42077 (branch `r27-join`) without changing it.
Nothing was run. Paths are under `packages/library/src/` unless written in full. Line numbers are those of that commit.
Sources: the list entries FR-832, FR-834 and FR-837 (read to their end); `task-R28-scope.md`; `scope-round-28.json`
(items "FR-837 (R892)", "FR-834 (S13, S14)", "FR-832 (test gaps)" and the critic's refutation of FR-828 R882); Rulings
R891, R892, R894 and R896 in the ledger; `task-FR834-second-look.md` (S13 and S14) and `task-FR834-fix-report.md`.

Verdict in one paragraph. The listed line (`destroy-jobs.ts:254`) is not the real fault. That catch is right, because a
committed destruction must not be reported as failed (R892 3). The fault is in `destroyAside` (:179-211). It forgets
the set-aside path before it tries (:182). It stops at the first file it cannot overwrite (`shredPath`, `fs/shred.ts:122-159`).
Its `finally` frees the folder's name even when the overwrite failed (:190-191). After that nobody owns the folder. A
moved-aside folder waits, readable, for a sweep. A folder overwritten in place is removed plainly at once by the job's
`releasePlace`. Neither kind is touched by a lock of an encrypted project: a decrypted copy of a destroyed recording
stays after the lock has answered. That breaks FR-825's rule, and the list did not name it.
The mend is kept inside `destroy-jobs.ts` and adds one option to `shredPath`:
1. `destroyAside` carries on past a file it cannot overwrite.
2. When it fails, it hands the folder (its path and its identity) to a small in-memory owner that tries again a few
   times over about six minutes, holding the folder's name meanwhile.
3. Every way the owner ends leaves nothing readable by name: success; a last plain removal (the end the sweep gives
   today, only sooner); a lock of the project (a synchronous removal, as FR-825's `holdPlace`); or the library's close
   (a bounded wait, then the plain removal).
No record, no new sentence, and no change to the certificate, the audit or the journal.

---

## 1. WHAT HAPPENS TODAY

### 1.1 The time line of one destruction with a running job (`retention.ts`, `destroy-jobs.ts`, `worker-client.ts`)

| t | Where | What |
|---|---|---|
| 0 | `retention.ts:356-357` `destroyRawLocked` | `beginDestruction(root, projectId)` (`destroy-jobs.ts:149-153`) puts the destruction in `destructions`. It knows only `root`, `projectId` and the covered files. It has no lock stop, no library handle and no bound. |
| 1 | `retention.ts:411` | `coverPlan`: from here on no new job starts on a planned file (`enterJob` :120-121 gives null). |
| 2 | `retention.ts:426` → `destroy-jobs.ts:219-240` `endJobsOn` | Every running job on a covered file is cut together (:229 `j.stop.abort()`). Two things set a folder aside. A worker job's own `onDestroy` (`worker-client.ts:693-700`) does it: `setAsideAndHold(tmp)` (`destroy-jobs.ts:278-294`) renames `.tmp/worker-<id>` to `.tmp/worker-<id>-<uuid>`, adds that name to `activeTemp`, and puts an empty file at the old name (held in `heldTemp`). For a queue item (`folder` set) it is `endJobsOn` itself at :230. When the rename fails (EPERM, for example), `setAsideAndHold` returns the path itself and the folder is overwritten **in place** (`leftInPlace`, `worker-client.ts:699`). Then come the waits: :231 one bound; :235 one more bound in all for a worker job outside its folder-reading steps. |
| 3 | :236 | A job that has ended gets `await destroyAside(j)`. **If that throws, the destruction throws before its change.** That is right (R892 3; the file is still live). |
| 3' | :237 | A job still running gets `void j.done.then(() => destroyAside(j)).catch(() => {})`, and a failure there is swallowed. |
| 4 | `retention.ts:427-428` | The seam, then `destroyProjectAssets`: the governed, audited change under the txn marker (R26) writes the certificate. `done.changed = true` (`retention.ts:467`). |
| 5 | `retention.ts:362` → `destroy-jobs.ts:250-255` `endDestruction(d, true, bound)` | :253 waits at most one bound for jobs still open. **:254 `await Promise.all(d.ended.map((j) => destroyAside(j).catch(() => {})))`**: a failure is swallowed and the certificate stands. |
| 6 | :256-266 | Each ended job is told. :260 `within(told(j), boundMs)` bounds a left job's journal write (that is S14). :262 tells a job that has not ended once it ends. |
| 7 | :267-269 | The destruction leaves `destructions`; `destroyRaw` returns its certificate. |

### 1.2 `destroyAside` (:179-211) step by step, and what a failure leaves

1. :180 `j.shred ??=`: memoised, so the work runs once per job, ever. A second call returns the same settled promise.
2. :181-182: `aside = j.aside; j.aside = undefined`. **The path is forgotten before anything is tried.**
3. :186 `inPlace = heldTemp.has(basename(aside))`.
4. :188 `await shredPath(aside)`, **with no identity** (`expect` is not passed). `shredPath` (`fs/shred.ts:122-159`)
   walks the folder (:131-142). It checks the folder before each child (:134), and each child is a recursive
   `shredPath`. **The first child that throws ends the whole walk** (:140; the comment at :120 says "Stops at its
   first failure"). The files after it in `readdir` order are not even tried.
5. :189-192 `finally`: for an in-place folder `placeHolder(aside)`, which fails when the folder is still there
   (`wx`; :346-352 swallows it); otherwise `activeTemp.delete(basename(aside))`. **The name is freed even on
   failure.** (On success this is the line S13 found unpinned.)
6. :193-208 `finally`: `j.markShredded()` (:194); for a queue item, its empty file is removed and its name freed
   (:196-207).

So, after a failure **after the change**:

| Kind of folder | What is on disk | Who touches it later, and how |
|---|---|---|
| Moved aside (`worker-…-<uuid>`, any of the four kinds) | The folder, with every file not yet overwritten. That includes files never tried because an earlier one failed. All are readable by name. The name is in neither `activeTemp` nor `heldTemp`. | (a) `WorkerClient.removeStaleTemp` (`worker-client.ts:1212-1224`) runs from `resumePending` (:445), which runs at the start, at each unlock and at a re-offer after a lock-cut job. After a destruction that went through, the cut job is cancelled (`worker-client.ts:574-576`), so nothing re-offers soon. (b) The next opening's sweep (`repo/repo.ts:599`). Both call `removeStaleEntry` (`destroy-jobs.ts:314-317`): `isSetAsideName` (:298, :304-306), then `overwriteEach` (:324-344; carries on, identity-guarded), then a plain `fsp.rm`. **Until one of these runs, nothing tries again, and the files can be read.** |
| In place, worker job (`worker-<id>`) | The folder at the held name. | `j.markShredded()` → `worker-client.ts:863` `releasePlace(tmp)` (`tmp-registry.ts:55-65`) → `rmSync(recursive)`: **a plain removal, at once**. If the worker had not ended (`:862`), its tail does the same at its end (`worker-client.ts:1005`). |
| In place, queue item (`worker-ocr-<uuid>`, `worker-proxy-…`, `worker-edit-…`) | The folder at the held name. | `free()` (:197-204) calls `rmSync(folder, { force: true })`, which is not recursive. It fails on a folder, the error is swallowed, and **the name is freed** (`heldTemp.delete`). The next sweep removes the folder **plainly**: a name with one uuid is not a set-aside name (:298). |
| Any, in an ENCRYPTED project, then a **lock** | The decrypted input copy (`in/`) and the plain outputs (`out/`). | **Nothing.** The job's `onLock` returns at once when `cut.at` is set (`worker-client.ts:683-688`), and it has been removed anyway (:852). No lock listener knows the aside folder. **The lock answers while a plain copy of a destroyed file lies under `.tmp`.** This is a breach of FR-825's rule (R852) that the list does not name. |

After a failure **before the change** (step 3), the destruction fails and the copy is a copy of a live file. The
end state is the same as in the table.

### 1.3 What can make `destroyAside` fail (each with where it throws)

| Cause | Where | Left on disk |
|---|---|---|
| A file that cannot be opened for writing: mode 0444 written by the worker, or EACCES | `openChecked` `fs/shred.ts:75` | That file and every later file of the walk. |
| A busy file (Windows sharing EBUSY/EPERM; ETXTBSY) | :75 or `fsp.rm` :142/:158 | The same. On Windows the removal of a file held open fails too. |
| Full disk: an overwrite needs new blocks on APFS and other copy-on-write systems (ENOSPC), or the fsync fails (EIO) | `overwriteThrough` :66-68 | That file, partly zeroed, and the files after it. |
| The guarded open refuses: a link at the last part (ELOOP → `NotTheCheckedFile("link")`), another inode (`"other"`, :84-87), or the name changed after a long overwrite (:156) | :77, :86, :156 | The same. A worker still running after a success's bound can replace its output by a rename. |
| A folder in the walk is no longer the one walked (`"folder"`, :114) | :134-139 (ENOENT ends quietly; anything else throws) | The rest of that folder. |
| The folder vanished (ENOENT at the top) | :125-127 | Nothing. That counts as success. |
| The drive went offline (EIO, ENOENT in the middle) | anywhere | Whatever is there. |
| The test seam `shredSeams.failFor` | :97, :145 | (Tests only.) |

---

## 2. THE DESIGN

### 2.1 In words

1. **Carry on.** `destroyAside` overwrites every file it can on each try. One file it cannot overwrite does not leave
   the others readable. `shredPath` gains `opts.carryOn`. In that mode a failing child is remembered and the walk goes
   on. The folder itself is removed only when every child went. The first failure is thrown at the end. A folder that
   is no longer the walked one still ends the walk at once, as today: nothing is followed. Only `destroyAside` passes
   the option. The stray-copies call (`repo/destroy.ts:212`) and every other caller keep stop-at-first.
2. **Identity, not name.** When a folder is set aside, its identity is taken at once, synchronously, by
   `lstatSync({ bigint: true })` of the path the job hands over (`JobHandle.setAside`, :131-133, and `endJobsOn`
   :230). Every try passes it to `shredPath(path, expect)`. That call already refuses a different inode at the top
   (`fs/shred.ts:130`), and the guarded open protects every file below. When the identity at the top is not the one
   taken, the owner leaves the folder alone and ends; it does not remove it.
3. **An owner after a failure.** When a try fails, `destroyAside` does not free the name. It hands the folder to
   `leftAside`, an in-memory map in `destroy-jobs.ts` keyed by path, with one entry per folder. Then it rethrows, so
   the outcome of step 3 in 1.1 is unchanged and :254 still swallows. The entry holds the folder's name (moved aside:
   in `activeTemp`; in place: still in `heldTemp`), so that neither sweep of this process touches it
   (`isStaleWorkDir`, `tmp-registry.ts:24-26`).
4. **Tries.** The delays are `RETRY_DELAYS_MS = [2_000, 10_000, 60_000, 300_000]`: four more tries, the last about
   6 min 12 s after the failure (open question Q1). Timers are `unref()`'d, and no destruction or close awaits a timer.
   When the folder is in place, each try first tries to rename it to a set-aside name. If the rename succeeds, the
   held name gets its empty file back, and from then on the folder is an ordinary set-aside folder, so a crash leaves
   a name the sweep overwrites.
5. **Ends, each with a known state:**
   - **(a) Success.** Nothing of the folder is left. The name is freed.
   - **(b) Give-up after the last try.** The identity is checked, then the folder is removed plainly (`fsp.rm`
     recursive, which removes a link as a link). This is exactly the end today's sweep gives (`removeStaleEntry`
     overwrites what it can, then removes plainly), only six minutes after the failure rather than at an unlock or
     the next opening. The bytes of a file that could never be overwritten may stay in freed blocks. The
     certificate's notice already calls the overwrite a best effort (`DESTRUCTION_NOTICE`, pinned by
     `retention-plan-stale.test.ts:389`).
   - **(c) Lock.** A listener on the project's lock stop (`repo.lockStopOf`, `repo/projects.ts:708-715`; aborted
     synchronously inside `lockProject`, :648) is registered when the entry is made. The entry is also ended at once
     if the stop is already aborted. The listener is synchronous: it clears the timer, checks the identity
     (`lstatSync`), runs `rmSync(path, { recursive: true, force: true })` and puts the empty file at an in-place name,
     exactly as `holdPlace` (`tmp-registry.ts:34-46`). So when `lockProject` has returned, nothing of the folder is
     left by name. A try that is in flight meets ENOENT and is ignored (the entry is over). A plain project's stop
     never aborts.
   - **(d) Close.** A close drain is registered once per `Library` (`onClose`, `library.ts:568-570`; awaited before
     the lock is released, :498-505). It ends every entry of that library: it clears the timer, waits for a try in
     flight at most one bound (`LOCK_CANCEL_BOUND_MS`, carried by the destruction), and then does the plain removal of
     (b). It never rejects, and it holds no turn.
   - **(e) Crash or quit.** Nothing in memory survives. A moved-aside folder carries a set-aside name, so the next
     opening's sweep overwrites it (`repo/repo.ts:599`). See 3.
6. **What is deferred.** For a folder **in place**, `markShredded` and the queue folder's `free()` are run by the
   owner when it ends, not at the first failure. Until then the held name stays held, so `releasePlace`
   (`worker-client.ts:863`) and the tail (:862) cannot remove the folder plainly under the owner. For a moved-aside
   folder they run at the first failure as today: the held name is a separate empty file. `j.shred`, the promise
   :236, :237 and :254 await, still settles at the end of the **first** try, so nothing waits for the tries.
7. **Nothing is recorded and nothing is said.** The set-aside name is the record a later opening reads: the sweeps
   already overwrite such names (R896 3). Telling the person is open question Q4. The version built here has no
   words.

This is applied to every failure of `destroyAside`, including one after a failed destruction, where the folder is a
copy of a live file (open question Q5). That is harmless, uniform, and covers R894's take-over without a special case.

### 2.2 File by file

**`fs/shred.ts`**
- `shredPath(path: string, expect?: FileId, opts?: { carryOn?: boolean }): Promise<void>`. In the folder branch
  (:131-143), with `carryOn`:
  1. For each name, check the folder (:134), unchanged: ENOENT returns quietly, and anything else (for example
     `NotTheCheckedFile("folder")`) is thrown at once, so a swapped folder is never walked on.
  2. Call `shredPath(join(path, name), undefined, opts)` inside a try. A failure is stored as `first ??= err`, and the
     walk goes on.
  3. After the loop: when `first` is set, throw it and leave the folder (and the failed files) in place. Otherwise
     `fsp.rm(path, recursive)` as today.
  
  The file branch is unchanged. The module comment says that the option exists and who uses it.

**`destroy-jobs.ts`**
- `interface Destruction` gains `readonly ends?: { library?: Library; lockStop?: AbortSignal; boundMs: number }`.
- `beginDestruction(root, projectId, ends?)` stores it.
- `RunningJob` gains `asideId?: FileId`.
- A new function `idOf(path): FileId | undefined` returns `lstatSync(path, { bigint: true, throwIfNoEntry: false })`
  as `{dev, ino}`, or undefined, and never throws.
- `JobHandle.setAside(path)` (:131-133): `entry.aside = path; entry.asideId = idOf(path)`.
- `endJobsOn` :230: after `setAsideAndHold`, `j.asideId = idOf(j.aside)` when it is set.
- `destroyAside(j)` (:179-211), the order of steps:
  1. As today: memoised; `aside = j.aside; id = j.asideId; j.aside = j.asideId = undefined`; `inPlace` as :186.
  2. `finishJob = () => { j.markShredded(); free the queue folder as :195-207 }`. This is today's outer `finally`,
     made a function.
  3. When `aside` is undefined: `finishJob()` and return.
  4. When `id` is undefined: `id = await lstat(aside, bigint)`. ENOENT means nothing is left: `finishJob()`.
  5. `try { await shredPath(aside, id, { carryOn: true }) }`.
     - On success: as today, `placeHolder(aside)` when in place, else `activeTemp.delete(basename(aside))`;
       `finishJob()`.
     - On failure: `leaveAside({ path: aside, id, inPlace, root: j.root, ends: j.ended?.ends, finish: inPlace ? finishJob : undefined })`;
       when not in place, `finishJob()` now; then rethrow.
- A new map: `const leftAside = new Map<string, LeftAside>()`. Its entries are
  `{ path, id, inPlace, root, ends, finish?, tries, timer?, inFlight?: Promise<void>, over: boolean, offLock?: () => void }`.
- `leaveAside(e)`:
  1. If `e.ends?.lockStop?.aborted`, end at the lock now (`endAtLock`) and return.
  2. `leftAside.set(e.path, e)`.
  3. Add a lock listener (`{ once: true }`) that calls `endAtLock(e)`; keep its remover in `e.offLock`.
  4. `watchClose(e.ends?.library)`, which registers one `onClose` drain per library (a `WeakSet`).
  5. `schedule(e)`.
- `schedule(e)`: `e.timer = setTimeout(() => void tryAgain(e), delays[e.tries]).unref()`, where `delays` is
  `retrySeams.delaysMs` under NODE_ENV "test", else `RETRY_DELAYS_MS`.
- `tryAgain(e)`:
  1. If `e.over` or the library is closed (`isClosed`), return.
  2. `e.tries++`.
  3. `e.inFlight = (async () => { … })()`, which does:
     - If `e.inPlace`, `moveOut(e)`: `idOf(path)` must equal `e.id`; then `renameSync(path, path-<uuid>)`; on success
       `activeTemp.add(newName)`, `placeHolder(path)`, `e.path = new` (and the map key is changed), `e.inPlace = false`,
       `e.finish?.()`, `e.finish = undefined`. If the rename fails, stay in place.
     - `await shredPath(e.path, e.id, { carryOn: true })`.
     - On success: `settle(e, "done")`.
     - On `NotTheCheckedFile` at the top (the identity at `e.path` is no longer `e.id`): `settle(e, "not-ours")`.
     - On any other failure: if `e.tries < delays.length`, `schedule(e)`; else `giveUp(e)`.
  4. Every error is caught, and `e.over` is checked after each await.
- `giveUp(e)`: if `idOf(e.path)` equals `e.id`, then `await fsp.rm(e.path, { recursive: true, force: true }).catch(() => {})`;
  then `settle(e, "removed")`.
- `endAtLock(e)` is **synchronous**:
  1. `e.over = true`; clear the timer.
  2. If `idOf(e.path)` equals `e.id`, run `rmSync(e.path, { recursive: true, force: true })` in a try.
  3. If in place, `placeHolder(e.path)`.
  4. `settle(e, "lock")`.
- `endAtClose(library)` (the drain):
  1. For each entry of that library's root: set `over`, clear the timer, and
     `await within(e.inFlight ?? Promise.resolve(), e.ends.boundMs)`.
  2. Then the removal of `giveUp` (identity checked).
  3. `settle(e, "close")`.
  4. It never rejects.
- `settle(e, how)`: `e.over = true`; `leftAside.delete(e.path)`; `e.offLock?.()`; for an in-place entry put the empty
  file back (`placeHolder`); otherwise `activeTemp.delete(basename(e.path))`; then `e.finish?.()`. When `how` is
  "not-ours", the name is freed as well, and the folder at that name is left to the sweeps as today (R906 6 states
  that limit).
- Test seams (inert outside NODE_ENV "test"):
  - `retrySeams.delaysMs?: number[]`.
  - `retrySeams.leftAside(): string[]`, the paths the owner holds now.
  - `retrySeams.timersRef(): boolean[]`, `hasRef()` of each timer.
- `endDestruction` (:250-270) is **unchanged**. :254 keeps its catch: the try again is already registered inside
  `destroyAside`, and a committed destruction is not reported failed (R892 3). The comment at :242-249 gains one
  sentence: a failure goes to the owner.

**`retention.ts`**
- :357: `beginDestruction(root, projectId, { library: repoLibrary(repo), lockStop: repo.lockStopOf(projectId), boundMs: LOCK_CANCEL_BOUND_MS })`.
  For an encrypted project whose lock is pending, `lockStopOf` returns an aborted stop (`repo/projects.ts:711`). A
  failure then ends at the lock at once, which is the lock's rule.

**Unchanged:** `worker-client.ts` (its `releasePlace` and tail now run when `shredded` resolves, which the owner
defers for a folder in place), `tmp-registry.ts`, `stored-copies.ts`, `repo/repo.ts`, the OCR, viewing-copy and edit
queues, and the Python worker (no pytest change).

**Size.** About 110 lines of product code in `destroy-jobs.ts`, 10 in `fs/shred.ts` and 1 in `retention.ts`. The
tests are in section 4.

---

## 3. WHAT EACH BAD MOMENT DOES

In every row the library's own records (source.json, the certificate, the audit log, the job journal) are written
only by the governed change and by the jobs' own told step, as today. The owner writes nothing but zeros into the
folder it was given, and removes only that folder. No crash can lose or double a transcript, a stored file or an
audit entry through it.

| Moment | End state |
|---|---|
| A crash after the set-aside and before the first try | As today: a set-aside name on disk. The next opening's sweep overwrites it (`overwriteEach`) and removes it. If the folder is in place, its name is the plain work name, and the sweep removes it plainly. That is today's limit and is not made worse. |
| A crash during the first try (a file half zeroed) | The same. The sweep overwrites it again. |
| A crash after the first try failed, while a timer waits | The same. The process is gone, so its in-memory hold goes with it. |
| A crash inside `moveOut`, between the rename and `placeHolder` | The folder is under a set-aside name and the held name is empty. The sweep overwrites the first, and there is nothing at the second. |
| A crash during a later try or during `giveUp`'s removal | Whatever is left carries the set-aside name, and the sweep overwrites it. |
| A lock (encrypted project) while a timer waits | `endAtLock` runs inside `lockProject`, synchronously. The folder is removed by name before the lock returns, and no try follows (the timer is cleared and `over` is set). |
| A lock while a try is in flight | The same. The try's open handle (POSIX) zeroes an inode that no longer has a name, then meets ENOENT. Its result is ignored. On Windows, removing a file held open fails, the same limit `holdPlace` states. |
| A lock while the **first** try (inside `endDestruction`) is in flight | Not changed: no listener exists yet. This is the class FR-828 R882 holds for a ruling (the critic's refutation), so it is open question Q3. |
| A lock after a failure BEFORE the change (the destruction failed) | The same as a lock while a timer waits. |
| A destruction arriving BEFORE the first one's tries end, on other files of the same project | Independent. Its `endJobsOn` sees only running jobs, never `leftAside`. Its folders get their own entries, because the paths are unique (uuid). |
| The same, on the same file | Refused at the plan ("This file was already destroyed", `retention.ts:396`). It changes nothing here. |
| A destruction arriving DURING a try | Independent. The two share only the disk. |
| A destruction arriving AFTER the owner ended | Nothing is left to meet. |
| Two failed folders at once (two jobs of one destruction, or two destructions) | Two entries with two timers. Each ends on its own. The close drain ends both, and one lock listener per entry ends both. |
| The same folder twice | Impossible. `j.shred` is memoised (:180), and the map is keyed by path. |
| The owner and a sweep at once | The sweep skips the name because it is in `activeTemp` (moved aside) or `heldTemp` (in place). `isStaleWorkDir` checks both. After `settle` the sweep may find what "not-ours" left, which is today's behaviour. |
| The owner and a job still running after a success's bound (in place) | It overwrites under it. That is the ruled rule after a change that went through (R891 1, R892 1). A file the worker replaces is refused by identity and tried again. After a failed destruction, `destroyAside` runs only after `j.done` (:236-237), so tries never run under live work. |
| A full disk (ENOSPC on a copy-on-write overwrite) | Tried again with the delays. If the disk is still full, `giveUp` removes the folder plainly, which frees the space. |
| A file that can never be overwritten (0444, an immutable flag, a share lock) | Four more tries, then the plain removal. An immutable file whose removal fails stays, its name freed, and the next sweep tries again. That is the bound: the next opening. |
| A guarded refusal of one file (a link, another inode) | The others are overwritten (carry on). Tried again. At the end, `fsp.rm` removes a link as a link and follows nothing. |
| The folder vanished | `shredPath` returns at ENOENT, which counts as success. |
| The top name now names another folder | "not-ours": nothing is overwritten or removed, the name is freed, and the owner ends. |
| The library closes | The drain clears the timers, waits for a try in flight at most one bound, removes the folder plainly (identity checked), and frees the name. The close waits at most one bound more than today, and only when a try is in flight. The drain never rejects. A library move closes first, so it is covered. |
| The library's drive goes offline | Tries fail and so does the removal. The name is freed at the end, and the next opening's sweep deals with it. |
| A restart | `leftAside` is empty. Only the sweep's path (5e) applies. |
| A destruction or a close hanging on the owner | Neither can. `endDestruction` awaits only `j.shred` (the first try, as today). The timers are `unref()`'d. The close waits at most one bound. |

---

## 4. TESTS FIRST

`F` is the new file `destroy-jobs-retry.test.ts`, unit level: real folders under a temp library's `.tmp`, fake jobs
made with `enterJob`, `beginDestruction`, `coverPlan`, `endJobsOn` and `endDestruction`, `shredSeams.failFor` to fail
a chosen file, `retrySeams.delaysMs = [50, 50, 50, 50]`, and hard links taken beforehand to read what was overwritten.
`E` is end-to-end: new tests appended to `fr834-destroy-ends-jobs.test.ts`, using its stand-in worker, `linksTo`,
`overwritten`, `plainInTmp` and `transcribe`. Each test fails by assertion on 4a42077.

| # | Name | Asserts | Catches, if removed |
|---|---|---|---|
| R1 (E) | "a set-aside folder whose overwrite fails once after a change that went through is overwritten by the next try" | `failFor` refuses `out/transcript.vtt` once. `destroyRaw` resolves with its certificate. Right after it returns, `retrySeams.leftAside()` holds the folder and the name is in `activeTemp`. Within 2 s both hard links read zeros over their full length, the folder is gone, `activeTemp` no longer has the name, and `leftAside()` is `[]`. | The hand-over in `destroyAside` (folder still on disk after 2 s); `schedule` |
| R2 (F) | "carry on: the first file cannot be overwritten; the others are zeroed when the destruction returns" | Three files in the aside folder; `failFor` refuses the first in `readdir` order every time. When `endDestruction` returns, the other two links read zeros and their names are gone; the refused file is still there. | `carryOn` in `shredPath` or its use in `destroyAside` |
| R3 (F) | "the name is held while the owner tries" | After a failure, `isStaleWorkDir(name)` is false, and `WorkerClient.resumePending` (its `removeStaleTemp`) leaves the folder and its bytes as they were (the link still reads the plain bytes). | Keeping the name in `activeTemp` (the old :191 on failure) |
| R4 (F) | "identity, not name: a folder swapped in under the set-aside name is neither overwritten nor removed" | After a failure, the test renames the real folder away and makes a new folder with a file and a hard link under the same name. After the next delay the new file's link reads its own bytes, the new folder is still there, and `leftAside()` is `[]`. | `expect` passed to `shredPath`; the identity check in `giveUp` |
| R5 (F) | "a file that can never be overwritten: four tries, then a plain removal; nothing readable by name; the name freed" | `failFor` always refuses one file. The calls for that path are counted: exactly 1 + 4. After the last delay the folder is gone; the other files' links read zeros; the refused file's link still reads its bytes (the known bound); the name is no longer in `activeTemp`. | `giveUp` (folder for ever); the try count; the cap |
| R6 (E) | "ENCRYPTED project: a failed overwrite after the change, then a lock: when lockProject returns, nothing of the aside folder is left, and no try follows" | `failFor` always refuses. `lockProject` is called while a timer waits. **With no await before the check**, `existsSync(aside)` is false, and `plainAnywhere(IN_MARK)` is `[]`. After four delays the `failFor` count for that path has not grown. | `endAtLock` (the folder survives the lock); the timer clear |
| R6b (F) | "a lock stop already aborted when the failure comes: the folder is removed at once" | `lockStop` is `AbortSignal.abort()`. When `endDestruction` returns, the folder is gone and `leftAside()` is `[]`. | The `.aborted` check in `leaveAside` |
| R7 (E) | "a close while the owner waits: the close returns within one bound and a margin; the folder is removed; no try after the close" | `failFor` always refuses. `kit.lib.close()` is timed (under `B + 1000` ms). The folder is gone, `leftAside()` is `[]`, and the `failFor` count does not grow afterwards. | The `onClose` drain; the `isClosed` check in `tryAgain` |
| R8 (E) | "a folder that could not be moved aside (EPERM), whose in-place overwrite fails once: its place stays held and nothing removes it plainly until the next try has overwritten it" | `renameFails` matches the job folder for the cut only; `failFor` refuses once. When `destroyRaw` returns: `heldTemp` still has `worker-<id>`, and the folder's links read the plain bytes (not removed by `releasePlace`). After the next delay: the links read zeros; the place is an empty file, released when the job's tail ends. | Deferring `markShredded` for a folder in place (without it, `releasePlace` removes it plainly at once); `moveOut` |
| R9 (F) | "the owner never holds up the destruction or the process" | With the real delays (no seam), `endDestruction` returns in under 1 s after a failure, and `retrySeams.timersRef()` is `[false]`. | `unref()`; any await of the tries |
| R10 (E) | "a failure BEFORE the change still fails the destruction, as before; the copy is still dealt with by the owner" | `failFor` refuses once while the job has left (:236). `destroyRaw` rejects. The original is not destroyed and nothing of the change exists (`walk(retention)` is `[]`, no destroy event). Within 2 s the aside folder's links read zeros. | Rethrowing after the hand-over (R892 3: without it, a failed destruction would return a certificate) |
| S13 (E, in `fr834-review-fix.test.ts`) | "the set-aside folder's in-memory name is freed once it is overwritten" | After a successful destruction with a job cut and moved aside, no name in `activeTemp` matches `isSetAsideName`, and `isStaleWorkDir` of the aside's name is true. | The success branch's `activeTemp.delete` (today :191) |
| S14a (E, there) | "a left job's journal write that hangs does not hang a destruction that went through" | `hooks.beforeClaim` never resolves for the cancel of the cut job (`cancelPendingJob` claims in the journal). `destroyRaw` returns within `2 * B + 1000` ms, raced against its own timer, and gives its certificate. The hang is released in `afterEach`. | `within(...)` at :260 (with plain `told(j)`, `destroyRaw` never returns) |
| S14b (E, there) | "…nor one that failed" | The same with the change failing at `retentionSeams.betweenPlanAndChange` (the `onAfter` path re-offers; the hang is put on the re-offer's claim). `destroyRaw` rejects within the bound. | :260 on the failure path (:269) |
| G1 (in `retention-plan-review.test.ts`, extending the three-sources test at :86) | "the stale attempt rewrote nothing" | `libraryState()` also records, for every file, `ino`, `mtimeNs` and `ctimeNs` (`stat` with `bigint`). `atNext` equals `afterStore` with these included, which a write that is rolled back would change even if it restored the bytes. Also, between the two seam calls no `txn-*` entry was ever made in `.tmp`: a watcher seam on `tx` begin, or a count of `runMutation` calls with op `retention.destroy`, is 0 for attempt 0. | The stale check placed before any write (`repo/destroy.ts:144-157` before :194): a mutation that checks each source just before writing it passes today's hash check (rolled back) and fails G1 |
| G2 (in `retention-plan-stale.test.ts`, the test at :389) | "the change's audit entry, value by value" | `ev[0].details` `toEqual` `{ op: "retention.destroy", certificate: <name of r.certificatePath>, certificateSha256: sha256(file text), backupsToRemove: ["Backups/<old>"], backupsUnreadable: [], destroyedAssets: [original.id, proxy.id], txn: <the change log's id for that change>, changes: <the exact count this build gives, each change named in a comment> }`, plus `action`, `entity` and `actor`. No `oldCopies*` or `warnings` key. | Each value at `repo/destroy.ts:223-232` and `repo/mutate.ts:551` |
| G3 (in `retention.test.ts`) | "a destruction drops its files' pending viewing proxies, and only theirs" | A source with two originals, A and B. `editPendingProxies` puts a pending proxy entry for each. Destroying A leaves `pendingProxies` equal to `[B's entry]`. Then destroying B leaves no `pendingProxies` key at all. | The filter at `repo/destroy.ts:181`; the `delete` at :185 |

Mutations a reviewer should try (each alone; each must fail by assertion): drop `carryOn` from `destroyAside` (R2);
free the name on failure (R3); drop `expect` (R4); remove `giveUp` (R5); remove the lock listener (R6); remove the
`.aborted` check (R6b); remove the drain (R7); run `finishJob` at once for a folder in place (R8); drop `unref` (R9);
swallow instead of rethrow (R10); S13 :191; S14 :260; G1–G3 as named.

---

## 5. WHAT DOES NOT CHANGE

These must stay, each with the existing tests that pin it; none of those tests is edited:
- **A committed destruction is never reported as failed** (R892 3): :254 keeps its catch. Pinned by
  `fr834-review-fix.test.ts` W2, N, B1 and S6 (they return certificates).
- **A set-aside failure before the change fails the destruction** (R896, the FR-837 entry). Pinned by R10 above and
  by `fr834-destroy-ends-jobs.test.ts` 11 (crash between end and change).
- **Nothing is overwritten under work still running after a failed destruction** (R891 1). Pinned by
  `fr834-review-fix.test.ts` F, B2 and X2. Tries begin only after the first one, which after a failure runs only
  after `j.done`.
- **The waits are bounded as ruled** (R892 2): `fr834-review-fix.test.ts` A, B1, B2, N11 and N; the first try's
  timing is unchanged.
- **R894's take-over**: X1, X2 and X3.
- **The in-place overwrite, its empty file and the held place**: PB1, PB2, PB3 and PB4 (success paths; unchanged
  because the owner is never reached when the first try succeeds).
- **The sweeps overwrite set-aside names and carry on** (R896 3, R906 7, R910 3): `fr837-working-copies.test.ts`
  N1 and the describes at :508, :528 and :570.
- **The lock's own rules** (FR-825): the lock files and `fr834-destroy-ends-jobs.test.ts` 10a and 10b.
- **Stray copies stop at the first failure inside the change** (`repo/destroy.ts:212`; the change fails, nothing
  committed): `retention-closing.test.ts` and `export/retention-r147.test.ts` use `failFor` there, unchanged.
- **The certificate, its notice and the audit entry**: `retention-plan-stale.test.ts:389`, `retention.test.ts:128`
  and G2.
- **The recovery warnings' sentences** (`repo/repo.ts` RECOVERY_WARNINGS), and every other sentence. No word a
  person sees changes. Nothing is logged.
- **The Python worker**: untouched.

---

## 6. OPEN QUESTIONS for the coordinator

**Q1. How long the owner tries.**
- (a) `[2 s, 10 s, 60 s, 300 s]`: four tries over about six minutes, then the plain removal.
- (b) Every five minutes until the close or a lock.
- (c) Only one try after 2 s.

**Recommended: (a).** A busy file (Windows) or a short burst of a full disk clears in seconds to minutes. A file that
can never be overwritten never clears, and holding it readable for hours buys nothing.

**Q2. The end after the last try.**
- (a) Remove plainly at once. This is the end the sweep gives today, sooner.
- (b) Free the name and leave the folder for the next sweep, which overwrites once more but can be days away.

**Recommended: (a).** The listed harm is a copy readable by name. (b) keeps exactly that.

**Q3. A lock during the FIRST try** (inside `endDestruction`, before any failure).
- (a) Not covered here. It is the conflict FR-828 R882 holds for a ruling (the lock's synchronous removal against the
  destruction's overwrite).
- (b) Register the lock listener when the folder is set aside, so that a lock always removes the folder synchronously,
  overwritten or not.

**Recommended: (a) now, with (b) named for the FR-828 ruling.** (b) changes the success path that three reviews have
passed, and decides that ruling by the back door.

**Q4. Telling the person, or recording it.**
- (a) Nothing. The set-aside name is the record the sweeps read.
- (b) Show the existing "destroy-incomplete" recovery warning (`repo/repo.ts`, the sentence about files that "could
  not be overwritten yet") when the owner gives up. These are existing words in a new situation, so the owner must
  read them.
- (c) An amendment to the certificate (a governed, audited change through `amendDestruction`). Its content is new
  words.

**Recommended: (a).** It needs no words. (b) and (c) go to the owner.

**Q5. Whether a failure after a FAILED destruction (a copy of a live file) is also tried again.**
- (a) Yes, uniformly.
- (b) Only after a change that went through.

**Recommended: (a).** It is harmless. It covers R894's take-over without a branch. It gives the lock rule to a
decrypted copy of a live file too.

**Q6. A folder in place: whether a try first moves it to a set-aside name.**
- (a) Yes, so that a crash leaves a name the sweep overwrites.
- (b) Overwrite in place only.

**Recommended: (a).** It is a few lines, and it reuses `setAsideAndHold`'s rule.

**Q7. Process.** The scope paper puts FR-834 S13 and S14 and FR-832's gaps under the LIGHTER process and R892 under
FULL, on one branch.
- (a) Build them on one branch (`fr-837-overwrite-retry`) under the FULL process.
- (b) Split them.

**Recommended: (a).** They are all destruction tests in the same files, and the scope paper groups them.
