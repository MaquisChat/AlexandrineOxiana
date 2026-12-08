# FR-837 (R892): a set-aside folder whose overwrite fails is tried again and ends in a known state (judged design)

With it, tests only: FR-834 S13 and S14, and FR-832's three test gaps.

I judged `design-FR837R892-whole.md` against the code in `/home/user/AlexandrineOxiana/.claude/worktrees/kg-join`
(branch `r27-join`, 4a42077). I ran nothing and changed nothing there. Paths are under `packages/library/src/` unless
written in full, and line numbers are those of that commit.

Verdict. The whole-design is mostly right about today's code, and its shape holds: an in-memory owner per failed
folder, a lock end and a close end, and no new words. Six attacks succeed against it as written (B3, B5, B6, B8, B11,
B12), and two of its tests are wrong (S14b cannot fail, and G1's second assertion would fail on today's correct code).
Section C is the design mended. The part that cannot be closed now is the first try's own window during a lock (FR-828
R882, which needs a ruling). That part is listed in H, not designed.

---

## A. WHAT HAPPENS TODAY (verified)

**A1. The time line** (`retention.ts:356-363`, `destroy-jobs.ts`):
- `retention.ts:357`: `beginDestruction(root, projectId)` (`destroy-jobs.ts:149-153`). It knows no lock stop, no
  library handle and no bound.
- `retention.ts:411`: `coverPlan`.
- `retention.ts:426`: `endJobsOn` (`destroy-jobs.ts:219-240`). At :229 `j.stop.abort()`. A worker job's own
  `onDestroy` (`worker-client.ts:692-700`) calls `setAsideAndHold(tmp)` and then `ending.setAside(aside)`, and
  `leftInPlace = aside === tmp`. A queue item's folder is set aside at :230. When the rename fails for any reason but
  ENOENT, `setAsideAndHold` (:278-294) returns the path itself, and the folder is overwritten in place.
- :236: a job that has ended gets `await destroyAside(j)`. If that throws, the destruction throws before its change.
- :237: a job still running gets `void j.done.then(() => destroyAside(j)).catch(() => {})`. A failure there is
  swallowed.
- `retention.ts:428`: the change, then `done.changed = true`.
- `retention.ts:362`: `endDestruction(ending, done.changed, LOCK_CANCEL_BOUND_MS)`. At :254
  `await Promise.all(d.ended.map((j) => destroyAside(j).catch(() => {})))` swallows the failure, and the certificate
  stands (R892 3). At :260 a left job's `told` is bounded by `within(...)` (S14).

**A2. `destroyAside` (:179-211).**
- :180 memoised: once per job.
- :181-182: `j.aside` is read and cleared before anything is tried.
- :186: `inPlace = heldTemp.has(basename(aside))`.
- :188: `shredPath(aside)` is called with no identity.
- `shredPath` (`fs/shred.ts:122-159`) stops at its first failure (comment :120, and the loop :132-141 has no catch
  around :140). The files after the failure in `readdir` order are never tried.
- :189-192 `finally`: in place, `placeHolder(aside)` (it fails silently while the folder exists, :346-352). Otherwise
  `activeTemp.delete(basename(aside))`, which frees the name **on failure too**. On success this is the line S13
  found unpinned.
- :193-208 `finally`: `j.markShredded()`, and for a queue item `free()` (`rmSync(folder, { force: true })`, which is not
  recursive, then `heldTemp.delete`).

**A3. What a failure leaves, and who touches it later** (verified):
- **Moved aside** (`worker-…-<uuid>`): the folder with every file not yet overwritten, readable, its name freed. It is
  touched again only by `removeStaleEntry` (:314-317), either through `WorkerClient.removeStaleTemp`
  (`worker-client.ts:1212-1224`, run from `resumePending` :445) or through the opening sweep (`repo/repo.ts:599`). Both
  run `overwriteEach` (:324-344, carries on), then a plain `fsp.rm`. Nothing else retries.
- **In place, worker job:** `markShredded` resolves `ending.shredded`. The `finally` of `runClaimed` registers
  `void ending.shredded.then(() => releasePlace(tmp))` (`worker-client.ts:862-863`), or the tail when the job was
  posted and not ended. `activeTemp.delete("worker-"+id)` (:872) runs synchronously before that callback, so
  `releasePlace` (`tmp-registry.ts:55-65`) removes the folder **plainly and at once** (`rmSync` recursive).
- **In place, queue item:** `free()` cannot remove a folder. Its error is swallowed, and the name is freed
  (`heldTemp.delete`). The next sweep removes the folder plainly (`worker-ocr-<uuid>` is not a set-aside name, :298).
- **Encrypted project, then a lock:** the job's `onLock` returns at once because `cut.at` is set
  (`worker-client.ts:683-688`). No listener knows the aside folder. After a failure the decrypted `in/` copy and the
  plain `out/` stay after `lockProject` has answered. This is a breach of FR-825's rule (R852), and the list does not
  name it (the whole-design found this; confirmed).
- A re-run of a job whose place is held is refused (`worker-client.ts:566`, `heldTemp.has("worker-"+id)` gives
  ALREADY_RUNNING). This matters for B11.

**A4. What can make `destroyAside` fail.** The whole-design's table 1.3 is right as to the lines: `openChecked`
`fs/shred.ts:75` (EACCES on a 0444 file, EBUSY/EPERM on Windows), `overwriteThrough` :66-68 (ENOSPC on copy-on-write,
EIO at `sync`), ELOOP gives `NotTheCheckedFile("link")` at :77, another inode gives `"other"` at :86 and :156,
`folderStill` gives `"folder"` (:114; ENOENT ends quietly at :137), a missing top counts as success (:127), the
removals at :142 and :158, and the seam `failFor` at :97 and :145. One correction: **every refusal of a child file is
`NotTheCheckedFile("other")`, the same kind as the refusal at the top (:130)**. A caller cannot tell the two apart by
the error. That is attack B3.

**A5. Lines the tests pin.** S13 is `destroy-jobs.ts:191`. S14 is :260 (success path, :266) and the same `tell` on
the failure path (:269). FR-832: the stale check `repo/destroy.ts:150-157` runs before the first write (:177). The
pending proxies are filtered at :181 and deleted at :185. The audit details come from `repo/destroy.ts:223-231` and
`repo/mutate.ts:551` (`{ op, ...recorded, txn: log.id, changes: tx.changes.length, warnings? }`). The marker file is
written only at the first step (`repo/txn.ts:175-180`). The existing test `retention-plan-stale.test.ts:420-423`
pins only the key order and `destroyedAssets`.

---

## B. THE ATTACKS

**B1. A crash between the failure and the first retry (moved aside).** The set-aside name is on disk, and the next
opening overwrites it (R896 3). **Fails** (as today).

**B2. A crash while the failed folder is still in place.** The name is `worker-<id>`, so the sweep removes it plainly.
The whole-design moves it to a set-aside name only at the first retry (2 s later). **Succeeds narrowly**: a window of
2 s in which a crash leaves the folder to a plain removal. It is not worse than today, but it is easily shrunk. Mend:
try the move at once at the hand-over (C, `leaveAside` step 1). The first rename failed while the job may still have
held a handle, and by the hand-over it has usually ended.

**B3. A child file is replaced (a worker still running after a success's bound renames its output in).** With
`carryOn` the walk finishes and throws its first error, `NotTheCheckedFile("other")`. The whole-design's `tryAgain`
reads "NotTheCheckedFile at the top" as **not ours**. It frees the name, stops, and leaves the folder readable for
the sweep: the very fault. **Succeeds.** Mend: `tryAgain` checks the top identity itself (`idOf`) before it calls
`shredPath`. Every error from `shredPath` is then "try again". A mismatch found by `shredPath`'s own check (:130, the
moment after) is retried, and the next try's `idOf` settles it.

**B4. A folder swapped in under the set-aside name.** `idOf` differs, so nothing is overwritten or removed and the name
is freed. The sweep may later overwrite what is there: that is today's limit, R906 6. **Fails** (bounded and known).

**B5. A failure that happens after the library's close has begun.** `close()` snapshots its drains when it is called
(`library.ts:502`, `ctl.drains.map`). `destroyAside` at :254 runs outside any write turn, so a close can run alongside
it. A failure that comes after the snapshot registers a drain that is never run. Its timer's `tryAgain` sees
`isClosed` and returns. **The name then stays in `activeTemp` for the life of the process**, so a reopening of the
library in this process **skips** the folder in its sweep (`isStaleWorkDir`). That is worse than today. **Succeeds.**
Mend: when the library is closed, both `leaveAside` and `tryAgain` end at once by the close's end. The closed check
is made in both places, not only in the drain.

**B6. The close drain's removal on a drive that has gone offline.** `fsp.rm` on a dead network drive can hang, and
`close()` awaits its drains without a time limit (`Promise.allSettled`, R247 d). **Succeeds** (a close hung by the
owner). Mend: the drain's removal is bounded by `within(…, boundMs)` as well. After the bound the name is freed, and
the next opening sweeps.

**B7. A lock while a retry is in flight.** `endAtLock` runs synchronously (`rmSync`, then the placeholder). The try in
flight meets ENOENT at its next `folderStill` (:137) or at its top. **Fails**, but only if `settle` is idempotent and
every continuation checks `over`. Mend: `settle` returns when the entry is already over. Also, an abort listener that
throws is reported as an uncaught exception, so `endAtLock` wraps every step.

**B8. A lock during the FIRST try (inside `endDestruction`).** No listener exists yet, so the folder is readable after
the lock answers until that try ends. **Succeeds; it happens today too.** This is FR-828 R882's conflict, which the
critic refuted as not buildable without a ruling (scope-round-28.json, critic.refuted[0]). Listed in H; not designed
here.

**B9. A lock before the failure.** `lockStop` is already aborted, so the folder is removed at once. **Fails.**

**B10. Two destructions, two jobs, or a destruction during a try.** The entries are keyed by unique paths and
`j.shred` is memoised (:180). `endJobsOn` sees only `running`, never the owner. **Fails.**

**B11. A destruction that fails before its change, with the folder in place.** The whole-design defers `markShredded`
for a folder in place, so `heldTemp` keeps `worker-<id>`. `onAfter(false)` calls `reofferIfFree`
(`worker-client.ts:576`), and the re-run is refused (`worker-client.ts:566`, ALREADY_RUNNING). When the owner ends and
`releasePlace` runs, nothing offers the job again until the next unlock or start. **Succeeds: a liveness regression.**
A transcription of a LIVE file stays pending without cause. Mend: in `worker-client.ts`, the `leftInPlace` branch
offers the project's jobs again after the release when the destruction that cut the job failed (C, worker-client).

**B12. The whole-design's S14b.** On the failure path `after(false)` is `reofferIfFree`, which is synchronous. It
returns before any bound, so removing `within` at :260 on that path cannot be caught end to end. **The test cannot
fail.** Mend: S14 is tested at unit level with a job whose `onAfter` never resolves (E).

**B13. G1 as the whole-design wrote it.** "A count of `runMutation` calls with op `retention.destroy` is 0 for attempt
0" is **false on today's correct code**: attempt 0 does enter the mutation, and the stale check throws inside it
(`repo/destroy.ts:156`). Mend: G1 compares identities and times (E), with no count of calls.

**B14. A file that can never be overwritten.** There are four retries and then a plain removal (the end the sweep
gives today, sooner). Its bytes may stay in freed blocks, which the certificate's notice already states. **Fails**
(known and bounded).

**B15. Removal under a reader.** After a change that went through, the owner may overwrite or remove a folder under a
queue item that has not ended. R891 1 and R892 1 already rule that for the first try, and the retries come later
still. After a failed destruction, the first try runs only after `j.done` (:236-237), and the retries come after
that. **Fails** (no new case).

**B16. The person's own files and links.** The owner acts only on a path under `.tmp` that it was handed, checked by
identity. Each file is opened with `O_NOFOLLOW` and an identity check (`openChecked`). Links are removed as links
(:158, `fsp.rm`). **Fails**, within the limits of R906 6 and R920 Q-2.

**B17. R26: governed, audited, crash-safe.** The owner makes no library change: it writes only zeros into its own
temporary folder and removes it. A transcript, a stored file or an audit entry cannot be lost or doubled through it.
**Fails.**

**B18. Restart with work half done.** The map is empty after a restart. Moved-aside names are swept with an
overwrite. **Fails**, except for B2's window, which the mend shrinks.

---

## C. THE FINAL DESIGN

**`fs/shred.ts`**
- `shredPath(path, expect?, opts?: { carryOn?: boolean })`. In the folder branch (:131-143) with `carryOn`, for each
  name:
  1. Run `folderStill` (:134) as today. On ENOENT: throw `first` if it is set, else return. Any other error is thrown
     at once, so a swapped folder is never walked on.
  2. Run `shredPath(child, undefined, opts)` in a try. On a failure, set `first ??= err` and go on.
- After the loop: when `first` is set, throw it and leave the folder. Otherwise `fsp.rm` the folder as today.
- The file branch does not change. The module comment names the option and its one caller.

**`destroy-jobs.ts`**
- `Destruction` gains `readonly ends?: Ends`, where
  `Ends = { lockStop?: AbortSignal; closed: () => boolean; watchClose: (drain: () => Promise<void>) => void; boundMs: number }`.
  `retention.ts` builds these functions, so `destroy-jobs.ts` does not import `library.ts`.
- `beginDestruction(root, projectId, ends?)` stores it.
- `RunningJob` gains `asideId?: FileId`.
- `idOf(path)`: `lstatSync(path, { bigint: true, throwIfNoEntry: false })` gives `{dev, ino}` or undefined. It never
  throws (wrapped in try).
- `JobHandle.setAside(path)`: `entry.aside = path; entry.asideId = idOf(path)`. This is synchronous, right after the
  worker's `renameSync`.
- `endJobsOn` :230: after `setAsideAndHold`, `j.asideId = idOf(j.aside)` when `j.aside` is set.
- `destroyAside(j)`:
  1. As today: memoised; `aside`, `id` and `inPlace` are read, and `j.aside` and `j.asideId` are cleared.
  2. `finishJob` is today's outer `finally` body (`markShredded`, and `free()` for a queue folder), as a function.
  3. When `aside` is undefined, run `finishJob()` and return.
  4. When `id` is undefined: `id = idOf(aside)`. If that is still undefined (nothing there), run `finishJob()` and
     return.
  5. `try { await shredPath(aside, id, { carryOn: true }) }`:
     - On success: in place, `placeHolder(aside)`; otherwise `activeTemp.delete(basename(aside))` (today's :190-191,
       success only). Then `finishJob()`.
     - On failure: `leaveAside({ path: aside, id, inPlace, root: j.root, ends: j.ended?.ends, finish: inPlace ? finishJob : undefined })`.
       When not in place, run `finishJob()` now. Then **rethrow** (so :236 still fails the destruction, and :237 and
       :254 still swallow).
- `leftAside: Map<string, Entry>`. An entry is
  `{ path, id, inPlace, root, ends, finish?, tries: 0, timer?, inFlight?, over: false, offLock? }`.
- `leaveAside(e)`, in this order:
  1. If `e.inPlace`, `moveOut(e)` now (mend for B2).
  2. If `e.ends?.lockStop?.aborted`, `endAtLock(e)` and return.
  3. If `e.ends?.closed()`, `endAtClose(e)` (not awaited; it is bounded) and return (mend for B5).
  4. `leftAside.set(e.path, e)`.
  5. Add a lock listener (`{ once: true }`) that calls `endAtLock(e)`, and keep its remover in `e.offLock`.
  6. `e.ends?.watchClose(drainRoot(e.root))`. `retention.ts`'s `watchClose` registers one `onClose` drain per
     Library (a `WeakSet` there), with `holdsTurn: () => false`.
  7. `schedule(e)`.
- `moveOut(e)` is synchronous:
  1. `idOf(e.path)` must equal `e.id`.
  2. `next = e.path + "-" + randomUUID()`; `activeTemp.add(basename(next))` **before** `renameSync(e.path, next)`, as
     `setAsideAndHold` does.
  3. If the rename fails: `activeTemp.delete(basename(next))` and stay in place.
  4. If it succeeds: `placeHolder(e.path)`, move the map key, `e.path = next`, `e.inPlace = false`, then run
     `e.finish?.()` once and clear it.
- `schedule(e)`: `e.timer = setTimeout(() => void tryAgain(e), delays[e.tries]).unref()`. The delays are
  `RETRY_DELAYS_MS = [2_000, 10_000, 60_000, 300_000]`, or `retrySeams.delaysMs` under NODE_ENV "test".
- `tryAgain(e)`:
  1. If `e.over`, return. If `e.ends?.closed()`, `endAtClose(e)` and return.
  2. `e.tries++`.
  3. `e.inFlight = (async () => { ... })().catch(() => {})`, which does:
     - If `e.inPlace`, `moveOut(e)`.
     - `now = idOf(e.path)`. If undefined, `settle(e)` (nothing is left). If it is not `e.id`, `settle(e, { notOurs: true })`
       (mend for B3: the identity is decided here, never from an error's kind).
     - `await shredPath(e.path, e.id, { carryOn: true })`. If `e.over`, return. On success, `settle(e)`.
     - On any error: if `e.over`, return. Otherwise `schedule(e)` while `e.tries < delays.length`, else
       `await giveUp(e)`.
- `giveUp(e)`: if `idOf(e.path)` equals `e.id`, `await within(fsp.rm(e.path, { recursive: true, force: true }), e.ends?.boundMs ?? 2_000)`
  (errors caught). Then `settle(e)`.
- `endAtLock(e)` is synchronous and never throws; every step is in its own try:
  1. If `e.over`, return. Set `e.over = true` and clear the timer.
  2. If `idOf(e.path)` equals `e.id`, `rmSync(e.path, { recursive: true, force: true })`.
  3. `settle(e, { already: true })`, which puts the placeholder back for a folder in place.
- `endAtClose(e)`, and `drainRoot(root)` = `Promise.all(entries of root).map(endAtClose)`:
  1. Set `over` and clear the timer.
  2. `await within(e.inFlight ?? resolved, boundMs)`.
  3. The removal of `giveUp`, identity checked and bounded (mend for B6).
  4. `settle`.
  It never rejects.
- `settle(e, opts?)` is idempotent: a `settled` flag returns at once (mend for B7). It then does:
  1. `e.over = true`; `leftAside.delete(e.path)`; `e.offLock?.()`; clear the timer.
  2. In place: `placeHolder(e.path)`. Otherwise `activeTemp.delete(basename(e.path))`.
  3. `e.finish?.()`.
  "Not ours" frees the name as well, and what is at that name is left to the sweeps (R906 6).
- Test seams (inert outside NODE_ENV "test"): `retrySeams.delaysMs`, `retrySeams.held(): string[]` (the paths the
  owner holds), and `retrySeams.timersRef(): boolean[]`.
- `endDestruction` (:250-270) does not change. Its comment gains one sentence: a failure goes to the owner, which tries
  again.

**`retention.ts`**
- :357 becomes `beginDestruction(root, projectId, ends)`, with:
  - `lockStop`: `repo.lockStopOf(projectId)` in a try. If it throws, leave it undefined: a plain project's stop never
    aborts anyway, and for a project whose lock is pending the stop comes back already aborted
    (`repo/projects.ts:711`).
  - `closed: () => isClosed(lib)` and `watchClose: (drain) => once per lib: onClose(lib, { drain, holdsTurn: () => false })`,
    where `lib = repoLibrary(repo)`.
  - `boundMs: LOCK_CANCEL_BOUND_MS`.

**`worker-client.ts`** (mend for B11; about 3 lines)
- `life` gains `destroyed?: boolean`. `onAfter` sets it (`worker-client.ts:574-577`) before doing what it does today.
- In the `leftInPlace` branch (:862-863), the release becomes:
  `void ending.shredded.then(() => { releasePlace(tmp); if (life.destroyed === false) this.reofferIfFree(projectId); })`.
  The tail branch does not change, because the tail already offers again (:1006).
- The success paths are not touched: there `destroyed` is true, so nothing is offered again.

**Unchanged:** `tmp-registry.ts`, `stored-copies.ts`, `repo/repo.ts`, `repo/destroy.ts`, the queues, and the Python
worker (no pytest change).

---

## D. WHAT EACH BAD MOMENT DOES

| Moment | End state |
|---|---|
| Crash before the first retry, moved aside | A set-aside name on disk; the next opening overwrites it, then removes it. |
| Crash while in place | `moveOut` was tried at the hand-over. If it worked, as above. If not, a plain sweep removal of `worker-<id>`, which is today's limit, now only when the rename keeps failing. |
| Crash inside `moveOut` | `activeTemp.add` comes before the rename, so a kill leaves either the old name (plain sweep) or the set-aside name (overwrite sweep). The placeholder is missing, which does no harm. |
| Crash during a retry or `giveUp` | What is left carries a set-aside name and is swept with an overwrite. |
| Lock while a timer waits | Removed synchronously inside `lockProject`, and no try follows. |
| Lock while a retry is in flight | The same. The try sees `over` and stops. On POSIX its open handle zeroes a nameless inode. On Windows, the holdPlace limit applies. |
| Lock during the first try | Not changed (H1). |
| Lock before the failure | Removed at once at the hand-over. |
| Close while a timer waits | The drain: bounded wait, bounded removal, name freed. It never rejects. |
| Close begun before the failure | `closed()` is true at the hand-over or at the retry, so the same end runs at once. No name is held for ever. |
| Drive offline | Tries fail. The removal is bounded. The name is freed, and the next opening sweeps. |
| Child file replaced | Retried. The top identity is still ours, so the walk takes the new file and overwrites it. |
| Top swapped | "Not ours": nothing is touched, the name is freed, and the folder is left to the sweeps (R906 6). |
| Never overwritable | Four retries, then a plain removal; the bytes may stay in freed blocks (the certificate's notice). |
| Failed destruction, in place | Retried as above. The job is offered again after the release (worker-client mend). |
| A second destruction meanwhile | Independent. |
| Destruction or close waiting on the owner | Neither does: `j.shred` settles at the first try, the timers are `unref`'d, and the drain is bounded twice. |

---

## E. TESTS FIRST

`F` is a new unit file, `destroy-jobs-retry.test.ts`: real folders under a temporary `.tmp`, jobs made with
`enterJob`, and `beginDestruction`, `coverPlan`, `endJobsOn` and `endDestruction` called directly. It uses
`shredSeams.failFor`, `retrySeams.delaysMs = [50, 50, 50, 50]`, and hard links made beforehand to read what was
overwritten. `E` is end to end, added to `fr834-destroy-ends-jobs.test.ts` with its stand-in worker and helpers.
R1 to R10 fail by assertion on 4a42077. S13, S14 and G1 to G3 **pass** on 4a42077, and each fails under its named
mutation (the whole-design said every test fails today, which is wrong for the pins).

| # | Name | Asserts | Catches |
|---|---|---|---|
| R1 (E) | a failed overwrite after a change that went through is retried | `failFor` refuses `out/transcript.vtt` once. `destroyRaw` resolves with its certificate. Right after it, `retrySeams.held()` has the folder and its name is in `activeTemp`. Within 1 s both links read all zeros, the folder is gone, the name is out of `activeTemp`, and `held()` is `[]`. | The hand-over in `destroyAside`; `schedule` |
| R2 (F) | carry on past one file | Three files; the first in `readdir` order is always refused. When `endDestruction` returns, the other two links are zeros and their names are gone; the refused file is still there. | `carryOn` in `shredPath` or in `destroyAside` |
| R3 (F) | the name is held while the owner tries | After a failure, `isStaleWorkDir(name)` is false, and `removeStaleEntry` called through a sweep stand-in leaves the bytes plain. | Freeing the name on failure (old :191) |
| R4 (F) | top swapped: nothing touched | The folder is renamed away, and a new folder with a linked file is put at the same name. After one delay the new link reads its own bytes, the new folder is there, and `held()` is `[]`. | `expect`/`idOf` in `tryAgain` and `giveUp` |
| R4b (F) | a child replaced is retried, not abandoned | After the first failure, a child is replaced by a new file through a rename. After one delay that new file's link reads zeros, the folder is gone, and `held()` is `[]`. | B3: classifying by the error's kind |
| R5 (F) | never overwritable: 1 + 4 tries, then removal | Calls of `failFor` for that path are exactly 5. Then the folder is gone, the others' links read zeros, the refused file's link reads its bytes (the known bound), and the name is freed. | `giveUp`; the count; the cap |
| R6 (E) | encrypted project: a lock while the owner waits | `lockProject` is called. **With no await before the check**: `existsSync(aside)` is false, and `plainAnywhere(IN_MARK)` is `[]`. After four delays the `failFor` count has not grown. | `endAtLock`; clearing the timer |
| R6b (F) | lock stop already aborted at the failure | `lockStop = AbortSignal.abort()`. When `endDestruction` returns, the folder is gone and `held()` is `[]`. | The `.aborted` check in `leaveAside` |
| R6c (F) | a lock during a retry in flight is settled once | `failFor` blocks on a promise during try 2; the stop is aborted; then the promise is released. `finish` (a spy) is called exactly once, there is no timer, and `held()` is `[]`. | Idempotent `settle`; `over` after the await |
| R7 (E) | a close while the owner waits | `kit.lib.close()` takes under `B + 1000` ms. The folder is gone, `held()` is `[]`, and `failFor` calls do not grow afterwards. | The drain |
| R7b (F) | a failure after the close began | `closed: () => true` from the start. When `endDestruction` returns (plus one tick), the folder is gone and the name is not in `activeTemp`. | B5: the `closed()` checks |
| R7c (F) | a drain whose removal hangs is bounded | `fsp.rm` is replaced by a never-settling promise through a seam on the removal. The drain resolves within `B + 500` ms, and the name is freed. | B6: `within` around the removal |
| R8a (E) | in place, the rename keeps failing | `renameFails` matches the job folder throughout, and `failFor` refuses once. When `destroyRaw` returns, `heldTemp` has `worker-<id>` and the links read the plain bytes (`releasePlace` did not remove them plainly). After one delay the links read zeros and the place is an empty file. | Deferring `finish` in place |
| R8b (E) | in place, the rename works at the hand-over | `renameFails` matches only the first rename. When `destroyRaw` returns, `worker-<id>` is an empty file or gone, a set-aside name holds the folder, and that name is in `activeTemp`. After one delay the links read zeros. | B2: `moveOut` at the hand-over |
| R9 (F) | no hold-up | With the real delays, `endDestruction` returns in under 1 s after a failure, and `timersRef()` is `[false]`. | `unref`; any await of the retries |
| R10 (E) | a failure before the change still fails the destruction | `failFor` refuses once at :236. `destroyRaw` rejects. The original is not destroyed and there is no destroy event. Within 1 s the aside links read zeros. | The rethrow |
| R11 (E) | in place after a failed destruction, the job runs again | `renameFails` throughout, `failFor` once, and the change fails at the seam. After the owner ends, the stand-in worker gets a second job for the same id (within 2 s), and `cancelAsks` stays 1. | B11: the worker-client offer |
| S13 (E, `fr834-review-fix.test.ts`) | the aside name is freed on success | After a successful destruction that cut and moved aside a job, no name in `activeTemp` matches `isSetAsideName`, and `isStaleWorkDir(asideName)` is true. | :191 (in the mend, the success branch's delete) |
| S14 (F, two cases) | a left job's told write is bounded | A job made with `enterJob`, `onAfter(() => new Promise(() => {}))`, then `leave()`. `endDestruction(d, true, 200)` and `endDestruction(d, false, 200)` each resolve within 200 + 300 ms (raced against a timer that fails the test). This replaces the whole-design's S14b, which could not fail (B12). | `within` at :260 on both paths (:266, :269) |
| G1 (`retention-plan-review.test.ts:86`) | the stale attempt rewrote nothing | `libraryState()` also records `ino` and `mtimeNs` (bigint `lstat`) of every file **and folder**. `.tmp`'s own mtime catches a marker made and removed; an inode catches a rewrite. `atNext` equals `afterStore`. The builder first checks which entries the library lock's heartbeat touches and leaves only their times out, saying so in the test. No count of `runMutation` calls (B13). | Moving the stale check (`repo/destroy.ts:150-157`) after the first write |
| G2 (`retention-plan-stale.test.ts:420`) | the audit entry, value by value | `ev[0].details` `toEqual` `{ op: "retention.destroy", certificate: basename(r.certificatePath), certificateSha256: sha256(text), backupsToRemove: ["Backups/<old>"], backupsUnreadable: [], destroyedAssets: [original.id, proxy.id], txn: <the id in that change's log line>, changes: <the count, each change named in a comment> }`, plus `action`, `entity` and `actor`. | Each value at `repo/destroy.ts:223-231` and `repo/mutate.ts:551` |
| G3 (`retention.test.ts`) | pending proxies: only the destroyed file's go | Two originals A and B, each with a pending proxy (`editPendingProxies`). Destroying A leaves `[B's entry]`. Destroying B leaves no `pendingProxies` key at all. | `repo/destroy.ts:181` and `:185` |

---

## F. MUTATIONS a reviewer should try (each alone; each must fail by assertion)

- `carryOn` dropped (R2).
- Name freed on failure (R3).
- `expect` and `idOf` dropped (R4).
- `tryAgain` classifies by `NotTheCheckedFile` instead of `idOf` (R4b).
- `giveUp` removed, or the cap changed (R5).
- No lock listener (R6).
- No `.aborted` check (R6b).
- `settle` not idempotent (R6c).
- No drain (R7).
- No `closed()` check (R7b).
- No `within` on the drain's removal (R7c).
- `finish` at once in place (R8a).
- No `moveOut` at the hand-over (R8b).
- No `unref` (R9).
- Swallow instead of rethrow (R10).
- No offer in worker-client (R11).
- The success branch's `activeTemp.delete` removed (S13).
- `within` removed at :260 (S14).
- The stale check moved after `writeSourceFile` (G1).
- `certificateSha256` or `changes` changed (G2).
- `:181` filtering every proxy, or `:185` keeping an empty array (G3).

---

## G. WHAT DOES NOT CHANGE (with the tests that pin it, none edited)

- A committed destruction is never reported failed (R892 3): :254 keeps its catch. Pinned by `fr834-review-fix.test.ts`
  W2, N, B1 and S6.
- A failure before the change fails the destruction: R10, and `fr834-destroy-ends-jobs.test.ts` 11.
- Nothing is overwritten under running work after a failed destruction (R891 1): F, B2 and X2.
- The bounded waits (R892 2): A, B1, B2, N11 and N. The first try's timing is unchanged.
- R894's take-over: X1, X2 and X3.
- Overwrite in place on success: PB1 to PB4.
- The sweeps overwrite set-aside names (R896 3, R906 7): `fr837-working-copies.test.ts` N1 and its sweep describes.
- The lock's rules (FR-825): the lock files, and `fr834-destroy-ends-jobs.test.ts` 10a and 10b.
- Stray copies stop at the first failure inside the change (`repo/destroy.ts:212`, no `carryOn`):
  `retention-closing.test.ts` and `export/retention-r147.test.ts`.
- `dropStoredCopies` (no `carryOn`): `fr837-working-copies.test.ts`.
- The certificate and its notice: `retention-plan-stale.test.ts:389` and G2.
- Every sentence a person sees. No log, and no Python change.

---

## H. WHAT IS LEFT OPEN ON PURPOSE (to be listed)

1. **A lock during the first try** (B8): the folder is readable after the lock answers until that try ends. This is
   FR-828 R882's conflict (unlink at the lock against overwrite), held for a ruling. Once it is ruled, the lock
   listener can be registered at the set-aside instead of at the failure.
2. **A file no one can overwrite** (a 0444 file, an immutable flag): it is removed plainly after the retries, and its
   bytes may remain in freed blocks. The notice covers this; a `chmod` before the overwrite could be weighed later.
3. **A crash while a folder that cannot be renamed is still in place**: a plain removal by the sweep (today's limit,
   now narrower).
4. **Telling the person, or a record a later opening reads**: none. That needs words (I Q3).
5. **Windows**: a removal at the lock of a file held open fails (the `holdPlace` limit).

---

## I. QUESTIONS FOR THE COORDINATOR

**Q1. How long to retry.**
- (a) 2 s, 10 s, 60 s and 300 s, then a plain removal.
- (b) Every five minutes until the close or a lock.
- (c) Once.

Recommended: (a).

**Q2. The end after the last try.**
- (a) A plain removal now.
- (b) Free the name and leave the folder for the next sweep.

Recommended: (a). (b) keeps the listed harm.

**Q3. Telling the person.**
- (a) Nothing.
- (b) The existing "destroy-incomplete" recovery warning (`repo/repo.ts:611-612`), which would be existing words in a
  new situation and is for the owner.
- (c) A certificate amendment, which needs new words.

Recommended: (a) now.

**Q4. Retry after a FAILED destruction too.**
- (a) Yes, uniformly, with the worker-client offer (B11).
- (b) Only after a committed one.

Recommended: (a). `destroyAside` cannot know at :237 whether the destruction will commit.

**Q5. A failure that comes after the library's close has begun** (removing in `.tmp` after the lock is released).
- (a) Remove at once anyway (identity checked, bounded) and free the name.
- (b) Only free the name, and leave the folder to the next opening.

Recommended: (a). The window is milliseconds, and (b) keeps a readable copy for days.

**Q6. Process.**
- (a) One branch, `fr-837-overwrite-retry`, FULL process.
- (b) Split the tests-only part (S13, S14, G1 to G3) under the LIGHTER process.

Recommended: (a). They are the same files.

**Q7. The lock during the first try (H1).**
- (a) List it under FR-828 R882 and wait for that ruling.
- (b) Register the listener at the set-aside now.

Recommended: (a). (b) would decide that ruling by the back door.
