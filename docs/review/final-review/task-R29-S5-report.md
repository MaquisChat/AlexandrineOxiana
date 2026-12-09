# Round 29, stage S5: builder's report

Branch `r29-s5-in-place` in worktree `.claude/worktrees/fr-833`, from 41b6968 (stage S4's head). Not pushed.

Commits (three, in order):
- dc9169b `FR-828 Part 0: the retry owner's lock end overwrites what it removes (C.5.1)`
- ccaf10f `FR-828 Part 0: a lock takes what a destruction has set aside (C.5.2, judge F1 and F7)`
- 15971f6 `FR-868: no recursive removal against a held place's own path`

The worktree is clean (`git status --short` empty). No process of mine is left.

## Part 1: the retry owner's lock end overwrites (C.5.1)

Built in `packages/library/src/destroy-jobs.ts`:
- `LeftAside.projectId` (line 388). It is given at the one call of `leaveAside` in `shredAside` (line 273) as
  `j.ended?.projectId ?? j.projectId`. Source: the destruction that cut the job (`j.ended`, set in `endJobsOn` before the
  cut). It is never undefined: `Destruction.projectId` and `JobInputRef.projectId` are both required strings, and
  `covers()` only matches a job whose project id equals the destruction's, so the two are the same id. For an
  encrypted project's job this is that project's id.
- `endAtLock` (line 536): under the same identity check, ONE call of
  `holdRemoveAndOwn(path, remove, { root: e.root, projectId: e.projectId, at: Date.now(), boundMs: e.ends?.boundMs ?? 2_000, watchClose })`.
  `remove` is today's `rmSync` for a set-aside name (Part 3 puts the synchronous twin there for a folder in place).
  Still synchronous; every step stays in its own `try`; `settle` follows as before.
- `watchClose` is NOT `e.ends?.watchClose` as the brief wrote. See "Where I built differently" (1). It is
  `lockWatch(e.root, e.ends)` (line 607), with `lockDrains` (line 600) and `drainRoot` (line 591) also draining the
  lock's entries.
- `LockOverwriteMeta` was checked: `root`, `projectId`, `at`, `boundMs`, `watchClose` all fit. `lock-overwrites.ts`
  is not changed at all.

## Part 2: a lock listener at the set-aside (C.5.2, F1, F7)

Built in `destroy-jobs.ts`:
- `RunningJob.shredding` and `RunningJob.offAside` (fields beside `asideId`).
- `destroyAside` (line 218) now wraps `shredAside` (line 230) in `try/finally { unwatchAside(j) }`: the listener is removed
  when the try has ended, after a hand-over to `leaveAside` (whose own listener then covers the folder), never when the
  try starts. `finishJob` also removes it (it is the deferred end step that `settle` runs for a folder in place).
- F1: `j.shredding = { path, id, inPlace }` is set right before `shredPath` (line 264) and cleared at that try's own
  end, success (line 277) or failure (line 269), before `leaveAside`.
- `watchAside(j)` (line 292) arms a `{ once: true }` listener on `j.ended?.ends?.lockStop`. It is called in
  `JobHandle.setAside` (line 168) and in `endJobsOn` right after the cut (line 656). Both orders: when `setAside` comes
  before `ended` is set, the call in `setAside` arms nothing (no `ended` yet) and the call in `endJobsOn` arms it; when
  `setAside` comes inside the abort (after `ended` is set, the worker client's order), `setAside` arms it and the
  later call in `endJobsOn` does nothing (`offAside` is already set). Armed once; never armed again after removal
  (`offAside` becomes a no-op).
- `asideAtLock(j)` (line 323): synchronous, in one `try`. It acts on `j.aside`, else on `j.shredding` not yet taken,
  under the identity check (`id` defined and `sameId(idOf(path), id)`). From `j.aside` it clears `j.aside` and
  `j.asideId`; from `j.shredding` it marks it `taken`. Then ONE `holdRemoveAndOwn(path, remove, meta)` with
  `at: Date.now()` and `boundMs: j.ended?.ends?.boundMs ?? 2_000` (the destruction's bound, P0-1). Then: a folder in
  place gets its empty file back (`placeHolder`; its name stays in `heldTemp`); a set-aside name is deleted from
  `activeTemp` by `asideAtLock` itself (F7), in both cases (from `j.aside` and from `j.shredding`).
- A try in flight: for a set-aside name it meets ENOENT at `folderStill` and returns quietly, or throws its earlier
  failure, goes to `leaveAside`, which sees the aborted stop and settles through `endAtLock`, which finds nothing. Both
  pinned.

## Part 3: FR-868

Built in `packages/library/src/fs/shred.ts`:
- `removeHeldFolder(path, untilMs?)` (line 299) and the synchronous twin `removeHeldFolderSync(path)` (line 326):
  `readdir`, remove each entry (recursively: entries are never a held place), then `rmdir` of the path. ENOENT or
  ENOTDIR at any answer (gone, or a file now): done, nothing touched. ENOTEMPTY/EEXIST at `rmdir`: what is inside is
  removed again, until `untilMs`; without `untilMs` one pass more (`HELD_PASSES = 2`, line 290), which is what Node's
  own recursive removal does at ENOTEMPTY; then the error is thrown (the removal has failed, treated as today). Never a
  recursive removal of the path itself.
- `shredPath`'s last removal of a folder (line 396) uses `removeHeldFolder(path)` for every folder it walks (a
  set-aside name, a folder in place, a subfolder). For a folder whose children are all gone this is the same as before.
- `removeBounded` (destroy-jobs.ts line 518) uses `removeHeldFolder(p, Date.now() + bound)` inside the same
  `within(…, bound)` as before (the `retrySeams.rm` seam is kept).
- The twin is used in `endAtLock` and `asideAtLock` for a folder in place (`inPlace`); a set-aside name keeps `rmSync`.

### Every place a held place's own path is removed, and what each uses now

| Place | Removal now | Twin needed? |
|---|---|---|
| `shredPath` last removal (fs/shred.ts:396), reached by `destroyAside`'s first try and the owner's `tryAgain` | `removeHeldFolder` (async) | Yes: this is the asynchronous removal a lock can land in (B1, and the first try's last removal). |
| `removeBounded` (destroy-jobs.ts:518), the owner's close and its last try | `removeHeldFolder` with the bound | Yes: asynchronous (A2). |
| `endAtLock` (destroy-jobs.ts:536), folder in place | `removeHeldFolderSync` | Not needed for safety: it runs synchronously inside the lock, and `settle` writes the empty file right after; nothing can interleave. Used because the ruling names it and to keep one rule. Mutation MRL shows it is equivalent. |
| `asideAtLock` (destroy-jobs.ts:323), folder in place | `removeHeldFolderSync` | Same as `endAtLock`: synchronous, empty file put back at once. Ruling's "Part 0's new hold-and-remove call". Mutation MRA equivalent. |
| `onLock` → `holdPlace` (tmp-registry.ts:36), via worker-client.ts:808 | unchanged `rmSync` recursive | Not needed: synchronous inside the lock, and no asynchronous removal of `tmp` can be under way then (the job's own `fsp.rm(tmp)` at worker-client.ts:830 runs before the listener is added, and the one at :1021 after it is removed). Design C.6 keeps `tmp-registry.ts` unchanged. Not changed. |
| `releasePlace` (tmp-registry.ts:55) | unchanged `rmSync` recursive | Not a lock: the place is released and its name let go in the same step. Not changed. |
| worker-client.ts:1021, the job's `finally` after a lock cut | unchanged `fsp.rm` recursive | Outside the ruling's list: the lock listener is already removed and the name is let go right after (`heldTemp.delete`), so no lock can put an empty file there that matters. Noted, not changed. |
| `finishJob`'s `free()` (destroy-jobs.ts, queue folder) | unchanged `rmSync(folder, { force: true })`, not recursive | Removes the empty file only; cannot remove a folder. |

## Tests (new file `packages/library/src/fr828-lock-aside.test.ts`, 25 tests)

Harness: a real library (`makeKit`) and encrypted project, so the lock is the real `lockProject`; jobs via `enterJob`,
cut by `beginDestruction`/`coverPlan`/`endJobsOn` directly; `node:fs` `renameSync` can be refused (folder in place);
`node:fs/promises` `lstat`, `open`, `rm`, `rmdir`, `readdir` can be held or watched; `node:fs` `rmSync`/`rmdirSync`
watched. `afterEach` aborts every stop, locks every encrypted project and runs every close drain a test made (so no
owner outlives its test), then the lock-overwrite registry check copied from fr828-lock-overwrite.test.ts (`settle`
only there, loudly, by test name). "Reads zeros" = size above 0 and every byte 0, through a read descriptor the test
opened before the lock.

First failures (seen before the code; all by assertion):

| Test | First failure | Pins |
|---|---|---|
| W10 | `expected false to be true` at `zeros(fd)` (S5-p1-red.log) | the owner's lock end zeroes the refused file; the set-aside name gone inside `lockProject`; nothing left |
| owner try in flight at the lock | passed before the code (a pin, as asked) | the try writes zeros by name into a now nameless file before the lock's own fill (`fills` empty), ends quietly: nothing tried after, no timer, nothing unhandled |
| close drain kept for a later owner | `expected +0 to be 1` at `entryCount()` (S5-p1-red.log) | lock's entry drained by the close; a later owner of the same library still ended at the close (catches the brief's direct `watchClose`, mutation MW) |
| F1's probe | `expected [ …(2) ] to deeply equal []` (S5-p2-red.log): the two marker files still named under `.tmp` | fault (2) |
| W11, no earlier failure | same words (S5-p2-red.log) | name gone at lock, try resolves, zeros, `activeTemp` freed, `shredded` resolves |
| W11, earlier failure | same words (S5-p2-red.log) | try rejects with the earlier failure, owner settles through `endAtLock` finding nothing, zeros, nothing left |
| lock before the first try | `expected false to be true` (goneAtLock) (S5-p2-red.log) | taken while the job runs; F7 (`activeTemp` freed at the lock) |
| lock after the destruction | passed before the code (pin) | the listener count on the stop back to before; nothing held |
| plain project | `expected +0 to be 1` (listener count while armed) (S5-p2-red.log) | no lock stop: nothing held; a plain stop's listener removed at the try's end |
| queue folder, set aside by `endJobsOn` | added after Part 2; red under M15 and MARME (S5-mut-M15.log, S5-mut-MARME.log) | arming in `endJobsOn` |
| `setAside` before `ended` | added after Part 2; red under M15 and MARME | the other order |
| swapped set-aside name | passed before the code (pin) | identity in `asideAtLock` (MIDA) and in `endAtLock` (MIDL) |
| helper: path a file at start | `expected false to be true` (S5-p3-red.log, against a stub that kept today's recursive removal) | leaves the file |
| helper: path a file at `rmdir` | same | leaves the file |
| helper: written once meanwhile | `expected +0 to be 2` (rmdir count) | removes again, folder gone, no recursive removal of the path |
| helper: written at every try, bound 300 ms | `expected 'removed' to be an instance of Error` | gives up at the bound, folder left, no recursive removal |
| helper: no bound | same words | one pass more, then fails |
| twin: three cases | `expected false to be true` | same, synchronous |
| B1 | `expected false to be true` at `isEmptyFile(place)` | owner's last removal under way at the lock |
| A2 | same | close's removal under way at the lock |
| W10 in place | passed with Parts 1-2 (the lock path is synchronous); red under M14, MW | place is the empty file at once, name held, zeros |
| W11 in place (both endings) | passed with Part 2 already; red under M15, MF1, MPH, MNTF | place guarded, try resolves, zeros |
| lock before the first try, in place | added after Part 3; red under M15 and MCLR | `asideAtLock` clears `j.aside` |
| lock during the first try's last removal, in place | `expected false to be true` at `fired.after()` | the place is the empty file right when that removal ends (before the try's own end puts one back) |

Existing tests changed (both reported as deviations below): `destroy-jobs-retry.test.ts` R6c expects 3 asks of the
seam, not 2; `fr834-destroy-ends-jobs.test.ts` 10a reads the zeros through held descriptors instead of hard links.

## Timing bounds in the tests

- Destruction bound `B = 300` ms; the lock's zeroing starts at `at + 300`. Every zero check first awaits
  `overwritesSettled(projectId, now + 5_000)`: a slow machine only delays it; the check is never at a fixed time.
  The catches are not timing-based (no entry at all, or a name still there).
- Owner try in flight: the lock's bound is 1 500 ms and the test asserts the try's zeros are read before the lock's
  fill starts (`fills` empty). The try writes about 580 kB after its release. Risk: on a machine so slow that this takes
  more than 1.5 s the test would fail falsely. It still bites: without the lock in between the file keeps its name.
- Retry delays: 60 000 ms where no retry must come before the lock; 50 ms for B1's one retry (the test waits for its
  hook up to 5 000 ms).
- Helper bound 300 ms: asserts it took at least 290 ms and under 5 000 ms.
- Close drain test: entry bound 5 000 ms, so only the drain can start it; the drain waits for its end.
- "Lock before the first try, in place": `endJobsOn(d, 2_000)`; the lock and the job's end happen well within it.
  If the machine took longer than 2 s, the test still passes, but the catch of MCLR would weaken (not a false failure).
- `within(h.shredded, 1_000)`; `afterEach` registry wait 10 000 ms.
- The new file ran three times in a row: 25/25 each (S5-final-aside-1/2/3.log, about 6.6 s of tests each).

## Mutations (each alone, restored with `git checkout --`; logs S5-mut-<id>.log)

| Id | Mutation | Caught by | How |
|---|---|---|---|
| M14 | `endAtLock` back to a plain `rmSync` | W10, W10 in place, close drain test | assertion |
| MW | `watchClose: e.ends?.watchClose` (the brief's form) | close drain test | assertion |
| MIDL | identity check dropped in `endAtLock` | swapped-name test; also I1 in destroy-jobs-retry.test.ts (S5-mut-MIDL-retry.log) | assertion |
| M15 | no listener at the set-aside | probe, W11 both, lock before, plain, queue, setAside-before, W11 in place both, in-place before, last removal | assertion (one extra error is the afterEach's `kit.close` meeting a folder still being written) |
| MF1 | listener acts on `j.aside` only | probe, W11 both, W11 in place both, last removal | assertion |
| MF7 | name not deleted from `activeTemp` | lock before, queue, setAside-before | assertion |
| MIDA | identity check dropped in `asideAtLock` | swapped-name test | assertion |
| MCLR | `asideAtLock` not clearing `j.aside` | lock before, in place | assertion |
| MPH | empty file not put back (folder in place) | W11 in place both, in-place before, last removal | assertion |
| MUW | listener never removed | lock after the destruction, plain project | assertion |
| MARME | no arming in `endJobsOn` | queue folder, setAside-before | assertion |
| MARMS | no arming in `setAside` | NOT caught | equivalent today: `endJobsOn` arms right after the synchronous abort in which `setAside` runs |
| MNTF | no in-place rule for the lock's empty file | W11 in place both | assertion |
| MRS | `shredPath` last removal back to recursive | B1, last removal | assertion |
| MRB | `removeBounded` back to recursive | A2 | assertion |
| MRL | `endAtLock` twin back to recursive | NOT caught | equivalent: synchronous inside the lock, nothing interleaves |
| MRA | `asideAtLock` twin back to recursive | NOT caught | equivalent, same reason |
| MHFA | helper removes a path that became a file (at `rmdir`) | helper rmdir test, B1, A2 | assertion |
| MHFS | twin removes a path that became a file | twin test | assertion |

None was caught only by a time-out.

## Final runs (each file alone, foreground, nice 10; logs in the shared scratch folder r29)

| File | Result | Log |
|---|---|---|
| src/fr828-lock-aside.test.ts (x3) | 25/25 each | S5-final-aside-1.log, -2, -3 |
| src/fr828-lock-overwrite.test.ts | 28/28 | S5-final-lockow.log |
| src/fs/fr828-held-copies.test.ts | 15/15 | S5-final-heldcopies.log |
| src/fs/fr851-overwrite-opens-what-was-checked.test.ts | 24/24 | S5-final-fr851.log |
| src/fr837-working-copies.test.ts (the only fr837-* file) | 25/25 | S5-final-fr837.log |
| src/fr834-destroy-ends-jobs.test.ts | 39/39 | S5-final-fr834.log |
| src/fr834-review-fix.test.ts | 26/26 | S5-final-fr834rf.log |
| src/fr825-worker-lock.test.ts | 56/56 | S5-final-fr825.log |
| src/fr828-own-process.test.ts | 69 passed, 1 skipped (K20, no media worker Python here, expected) | S5-final-ownproc.log |
| src/fr828-fill-syncs-and-closes-once.test.ts | 2/2 | S5-final-fillsyncs.log |
| src/destroy-jobs-retry.test.ts (added: destroy-jobs.ts changed) | 19/19 | S5-final-retry.log |
| apps/library-service src/fr828-service-lock-overwrite.test.ts | 2/2 | S5-final-svc-lockow.log |
| apps/library-service src/fr825-service-lock.test.ts | 10/10 | S5-final-svc-lock.log |
| typecheck packages/library | clean | S5-final-tc-library.log |
| typecheck apps/library-service | clean | S5-final-tc-service.log |

No test failed by a time-out at any point.

## `git diff --stat 41b6968..HEAD`

```
 packages/library/src/destroy-jobs-retry.test.ts    |    4 +-
 packages/library/src/destroy-jobs.ts               |  171 +++-
 packages/library/src/fr828-lock-aside.test.ts      | 1003 ++++++++++++++++++++
 .../library/src/fr834-destroy-ends-jobs.test.ts    |   23 +-
 packages/library/src/fs/shred.ts                   |   78 +-
 5 files changed, 1263 insertions(+), 16 deletions(-)
```

Product code added, without comments and blank lines: about 162 lines over the three parts (the twin is about 25 of
them). That is at the edge of the brief's "about 150"; I did not stop.

## Where I built differently from the brief, and why

1. **`watchClose` in the lock's meta (Parts 1 and 2).** The brief says `watchClose: e.ends?.watchClose`. That fits the
   type, but `Ends.watchClose` (retention.ts `ownerEnds`) keeps ONE drain per library: the first given. If a lock's
   drain came first (an owner whose lock stop was already aborted at the failure, or Part 2's take before any owner
   exists), the owner's own close drain would never be registered for that library, and a later owner there would
   never be ended at the close (an FR-837 regression). So the lock's drain goes through the owner's drain: `lockWatch`
   records it per root and passes `drainRoot(root)` to `ends.watchClose`; `drainRoot` runs both. Pinned by the close
   drain test; the brief's form is mutation MW, caught. `lock-overwrites.ts` is unchanged.
2. **A stop already aborted when the folder is set aside arms nothing.** I first took the folder at once in that case;
   that broke the existing R6b harness. Now the destruction overwrites the folder as before, and a failure goes to the
   owner, which ends at once through `endAtLock` (existing behaviour).
3. **A folder IN PLACE taken during a try.** The walk then meets the lock's empty file, not nothing:
   `folderStill` throws `NotTheCheckedFile("folder")`, not ENOENT. To end that try "without throwing", `shredAside`
   treats exactly that error, when the lock has taken the folder (`taken`) and it is in place, as a folder that is
   gone (`done()`). Consequence: for a folder in place, an earlier failure of that try is not thrown; the lock has held
   and removed that file (zeroed at the bound, or counted under P0-4), and a destruction before its change then waits
   for the zeroing (`overwritesSettled`). For a set-aside name both endings are as the brief says. Pinned by both W11
   in place tests; mutation MNTF.
4. **Two existing tests edited.** `destroy-jobs-retry.test.ts` R6c counted the seam's asks (2); the lock's own guarded
   open now asks the same seam once inside the lock: 3, with a comment. `fr834-destroy-ends-jobs.test.ts` 10a used hard
   links to see zeros; the lock now takes that set-aside folder, and a file with a second name is never written by the
   lock (design B1), so it reads zeros through held read descriptors after `overwritesSettled`.
5. **Tests added after their part's commit.** Three tests (queue folder, `setAside` before `ended`, lock before the
   first try in place) were added while preparing the mutations and folded into the Part 3 commit (interactive rebase
   is not available). Their red is shown by mutations M15, MARME and MCLR, which restore the earlier code's behaviour.
6. **The helper is used for every folder `shredPath` removes**, not only a held place's: `shredPath` does not know
   which folder is a held place, and for a folder whose children are gone it is the same removal.
7. **Mutation runs and a few checks ran two or three single test files one after another in one shell call**
   (always sequentially, never side by side). In one early call I ran the typecheck and a test file one after the other.

## What I am unsure of

- The in-place rule of point 3: a destruction can now go through while a file of that folder was not overwritten by
  its own try. It relies on the lock's hold and the destruction's wait. A reviewer may prefer that the try throw.
- In a plain project `ownerEnds` gives a lock stop that never aborts, so a listener is armed there too (removed at the
  try's end). A job that never ends keeps that listener and its job record alive. The owner already does the same.
- The sync twin's pass count (2) inside a lock: if another process keeps writing into a folder in place, the twin
  throws after two passes; `holdRemoveAndOwn` swallows it and the empty file cannot be written (the folder is still
  there). That is the same outcome as today's `rmSync` failing.
- The owner-try-in-flight test depends on the try finishing within 1.5 s after its release.
- `lockDrains` keeps one closure per library root for the life of the process.

## Where an adversarial reviewer should attack first

1. `asideAtLock` and `shredAside` together: `j.shredding` set/cleared/taken across the awaits, and the in-place rule
   (point 3). Try a lock between `j.shredding` being cleared and `done()`; a lock during `leaveAside`'s `moveOut`.
2. `lockWatch`/`drainRoot`: a close while both an owner and a lock entry exist; a library closed and reopened at the
   same root.
3. `removeHeldFolder`'s answers on Windows (`rmdir` of a file: ENOENT or ENOTDIR assumed) and on a network share.
4. The unchanged removals listed in the FR-868 table, especially worker-client.ts:1021.
5. A queue item (OCR, viewing copy, transcript edit) cut and then locked, in the real queues, not only through
   `enterJob` as here.
