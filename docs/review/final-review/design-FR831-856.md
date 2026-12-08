# FR-831 (the lock half) and FR-856: the judged design

The code was read in `/home/user/AlexandrineOxiana/.claude/worktrees/kg-join` (branch `r27-join`, commit 4a42077),
read only; nothing was run. Paths are under `packages/library/src/` unless written in full. Every line number below
was opened and read in that commit. Bound by: FR-831 and FR-856 as listed (final-review-list.md), the round's scope
(task-R28-scope.md, row `fr-831-856-bulk`; the critic made FR-856 FULL and said FR-831's lock half can be built
without decision 38), Ruling R852 points 7-8, R857 point 7, R866, R708 I1 (a locked preview gets the locked refusal,
never a summary), R729 N2, R896 3, R918, R919, R920, R26.

Verdict on the design under judgment (`design-FR831-856-whole.md`): its reading of the code is right in every
load-bearing claim; its FR-856 mend holds; its FR-831 mend holds except for two windows that it leaves open and that
are mended here (B, attacks A5 and A6): the lock listener is removed BEFORE the dry scan's own last removal of its
folder, so a lock during that removal answers while plain entries are still on disk; and a `mkdir` of the folder that
lands inside `holdPlace` (between its removal and its empty file) leaves a folder after the lock. Its Q1 becomes part
of the design (R708 I1 already rules it). Two pre-existing faults of FR-825's real run surfaced in the attacks; they
are listed (H), not mended here.

---

## A. WHAT HAPPENS TODAY (verified)

### A.1 The model: FR-825 for the real run's `batch-<id>`

- `tmp-registry.ts:17` `heldTemp`; `:24-26` `isStaleWorkDir`: a `capture-`, `worker-`, `batch-` (so `batch-dry-`
  too) or `find-` name is a leftover unless in `activeTemp` or `heldTemp`. Used by the open's sweep
  (`repo/repo.ts:596-599`) and the worker client's sweep (`worker-client.ts:1222`).
- `tmp-registry.ts:34-46` `holdPlace(path)`: name into `heldTemp` FIRST, `rmSync(recursive, force)` (error
  swallowed), `writeFileSync(path, "", {flag: "wx", mode: 0o600})` (error swallowed). Synchronous.
- `tmp-registry.ts:53-63` `releasePlace(path)`: unless the name is active again, removes what is at the path; then
  drops the name from `heldTemp`.
- `repo/projects.ts:636-654` `lockProject`: for an ENCRYPTED project the stop is aborted inside the call itself
  (`:647-649`), before any await, so listeners run synchronously within `lockProject`. `:708-715` `lockStopOf`: an
  already-aborted signal while locked or a lock is pending; a plain project's stop never aborts.
- `import/bulk/run.ts:1131-1134` `run` registers `cleanupAtLock` on the stop before its first await.
  `:1030-1036` `cleanupAtLock`: `cutAtLock = true`, `activeTemp.delete`, `holdPlace(<lib>/.tmp/batch-<id>)`.
  `:1010-1022` `ensureWorkDir` refuses once `cutAtLock` (checked BEFORE its awaits only). `:1326` the listener is
  removed in `run`'s `finally`. `:1040-1054` `cleanup`: name out of `activeTemp`; if held: `unpackingInFlight` →
  `holdPlace` again, else `releasePlace`.
- `import/bulk/scan.ts:289-298` `removeLateUnpacking(dest)`: removes `zip-<n>`; if the work name is held and no
  unpacking is in flight, `releasePlace(work)`; else, if not active, `rmdir(work)`. Name-generic: works for
  `batch-dry-<id>`. `:300-306` `unpacking` / `unpackingInFlight`. `:327-352` the count is taken synchronously when the
  op starts and released in its `finally`, before `onLate` runs. `fs/source-stop.ts:378-385` `abandonable`: an
  already-aborted stop rejects without starting the op; otherwise the op starts after `seamBefore`, which in production
  has no hook (`:104-107`), so by the time a lock arriving from another task is seen, the op has counted itself.
- What the real run answers after a lock: `run.ts:1306-1311` state `failed` with "The project was locked during the
  import; unlock it and resume the batch.", resumable.
- `run.ts:2332-2355` `dropItemCopies` returns at once when `cutAtLock` (`:2335`); `workReal` serves only to compare
  adapter-handed real paths with the work folder (`:2319`, `:2336`). `holdPlace` uses the spelled path.

### A.2 FR-831: the dry scan today (`run.ts:3287-3446`)

1. `:3297-3299` the stop is taken; a locked project gets `BatchRefusedError(LOCKED_REFUSAL, false, "locked")`.
2. `:3301-3303` awaits (`refuseLibrarySource`, `dryRunPolicy`) with nothing listening on the stop.
3. `:3306-3308` `name = batch-dry-<newId>`, `dir`, `made = false`.
4. `:3322-3337` inside `try`: `adapter.scan(AbortSignal.any([ac.signal, lockStop]), {workDir, ...})`. `workDir`
   (`:3324-3331`): `activeTemp.add`, `mkdir(dir, recursive, 0o700)`, `made = true`. No lock check, no listener.
   The generator is lazy: `workDir` is first called while the loop at `:3345` pulls items.
5. Callers of `workDir`: `scan.ts:314` (archive: `dir/zip-<n>`, BEFORE its `scanRead`, so today an archive met after
   a lock still makes the folder); `zotero-local.ts:428` and `calibre.ts:210` (database copies; `sqlite-copy.ts:178`
   non-recursive `mkdir`); `zotero-web.ts:1069-1070` (`mkdir(dir/zotero-web, recursive)`, no signal check; the dry
   scan downloads nothing, `:1167`).
6. `:3436` lock check after `spaceOfScan`; `:3437-3439` catch: a lock answers `locked()`.
7. `:3440-3444` `finally`: `activeTemp.delete(name)`, `if (made) await fsp.rm(dir)`.
8. At a lock: abandoned unpacking (`scan.ts:316-320`) keeps writing until it answers; the folder stays until step 7;
   after step 7 a late `mkdir -p` in the extraction can re-create `dir/zip-<n>` and write; `removeLateUnpacking` then
   removes it on its answer. Meanwhile the name is neither active nor held, so a sweep may also take it. This is FR-831.
   The dry scan writes no audit event and stores nothing (`:3243-3244`, `:3279-3283`).

### A.3 FR-856: the group's store today

1. `run.ts:2069-2074` an item that is not located and not an archive entry is queued with a placeholder; `flush()` at
   `GROUP`. Other callers of `flush`: `:2076`, `:1898`, `:1933`, `:1941`, `:1395`, `:2539`, `:1070` (`checkpoint`,
   which `namedTags` calls at `:2000` inside a merge), `:1281`, `:1341` (after a stop, errors swallowed).
2. `:2113-2117` `flush`: `queued = this.group`; `serialStore(flushInner)`; only if it returns, `dropItemCopies` for
   every queued item (FR-849).
3. `:2155-2159` `flushInner`: `refreshDeleted` (incremental), then `this.group = []`.
4. `:2160-2173` only when `othersStored()` (`:2127-2133`): per item `dropPending`, `await recheck`, outcome →
   `latest.set`; null → placeholder back, `still.push`. No catch.
5. `:2140-2153` `recheck`: same file stored → duplicate; certain same-file → duplicate; skip mode → duplicate; merge
   mode and not doubted → `this.merge` (`:2151`) → `serialStore` (re-entrant, `import/project-queue.ts:29-31`) →
   `mergeInner` (`:2481-2512`): `revalidate` (reads through `this.read`, abandonable at a cancel or the lock; a stale
   folder → `SourceFolderNotAnsweringError`), `repo.getSource` (may throw `ProjectLockedError`, `KeyWipedError`,
   `NotFoundError`), `namedTags` (each new tag its own change through `createTag`, then `checkpoint("running")`, which
   saves `this.pending`), `planProxies`, `changeSource` (`:2750-2794`): one `importChange` (R26 marker, audit, journal
   line with `this.pending.slice(0, flush)` in the same change); on refusal `PolicyDeniedError` with the deny audited
   by the mutation; `this.pending` is only sliced after success (`:2792`), so queued lines are not lost. After the
   commit: `dropStored` (never throws), `dedupe.add`, `startProxies` (an enqueue).
6. A throw leaves the loop; the rest of the group gets no line and is not stored in this run; the error lands at the
   caller: an item path (`:1409-1411` → `itemError` of the CALLING item: `failed` with the merge's reason, one deny
   counted for it), `checkpoint`/scan end (`:1286-1321`: batch `failed`, the deny's reason as the note,
   `deniedByRules`), `backfillOnly` (`:2554-2556`: swallowed, the item reads unchanged), `:1341` swallowed.
7. `:2226-2253` the group's own catch rethrows exactly: `ProjectLockedError`, `AbortError`, full disk,
   `RecoveryPendingError`, closing cut (`:748`: `LookupCancelledError`, `LibraryClosedError`, `BatchSuspendedError`),
   `SourceFolderNotAnsweringError`; otherwise each item through `createOne` (whose `createOneInner` runs the same
   `recheck`, `:2263-2266`) in a per-item `try/catch` → `itemError` (`:2246-2251`).
8. `:1497-1523` `itemError`: `stopCondition` first (`:1420-1425`); then rethrows `SourceFolderNotAnsweringError`,
   `ProjectLockedError`, full disk, `RecoveryPendingError`, `AbortError`, closing cut; `PolicyDeniedError` →
   `denies[reason]++` and `failed(reason)`; `UnsafeFileError` → `failed(REASONS.unsafe)`; else
   `failed(failedReason(cause))` with `cause` and a debug line. Lines go to `this.pending` (`queue`, `:1620-1624`).
   The rethrow list equals the group catch's list. Not in either: `KeyWipedError` (`repo/errors.ts:58-60`
   `isLockedRefusal`; thrown by `crypto/format.ts:103` when a lock wipes the key during a decryption). Because
   `serialStore` is the import's own queue and not the core's write turn, a lock can wipe the key while
   `mergeInner`'s `getSource` decrypts.
9. Deny counts: `:869` a per-run map; `:1060-1066` `syncRecord` writes them as `{action: "store", result: "deny",
   reason, items}` and drops earlier `items` entries (H, point 7).
10. A resumed batch retries once each item whose newest line is `failed` with no source (`:942-943`).

### A.4 Corrections to the design under judgment

- It cites `fr837-bulk-copies.test.ts` T7 at `:1334-1363` and T5 at `:676-689`: T5 begins at `:676`, T7 at `:1340`;
  the `queued()` helper is elsewhere in the file. The mock of `repo.js` (`:62-79`) wraps `createSourceRefusing` and
  `createSourcesRefusing` only; `importChange` must be added.
- 3.1 row "A full disk": if `writeFileSync` fails the name stays HELD (it is added first), not "unheld"; no file holds
  the place. Harmless on a full disk; corrected in D.
- 3.1 row "Lock while `mkdir(dir)` is in flight": "either removed or EEXIST" is not all: the `mkdir` runs on the
  thread pool and can land between `holdPlace`'s `rmSync` and its `writeFileSync` (attack A6).

---

## B. THE ATTACKS

Each with its steps and outcome against the design under judgment ("the draft") and against the final design (C).

**A1. Lock while an entry lies unpacked.** Dry scan of an encrypted project has written `dir/zip-1/x.pdf`; lock.
Draft: `atLock` runs inside `lockProject`, the folder goes, an empty file holds the place. Holds. Final: same.

**A2. Lock while an unpacking is in flight, then its late write.** The unpacking is counted (A.1). Lock → place held;
the scan throws → `finally`: in flight → place stays held; the extraction's next `mkdir -p` fails (ENOTDIR on the
empty file); its failure or late answer → `removeLateUnpacking` → `releasePlace`. A sweep meanwhile skips the held
name. Holds in both.

**A3. Lock during the policy awaits (before the listener).** The stop is already aborted when the listener is added;
an aborted signal never fires. Draft step 3 (`if (lockStop.aborted) throw locked()` at the top of the `try`) refuses
before the scan is asked. Today an archive would make the folder (A.2 step 5) after the lock. Holds in both.

**A4. Lock after the listener, before any `workDir`.** `holdPlace` writes the empty file; every later `workDir`
refuses (draft step 4). `finally`: nothing in flight → `releasePlace` removes the file. Holds in both.

**A5. Lock during the dry scan's own last removal.** Scan ended normally (no lock), the folder still holds something
(a hand-made adapter's file, a database copy not yet removed, `zotero-web/`). The draft's `finally` removes the
listener FIRST, then `await fsp.rm(dir)`. A lock now: nothing listens; `lockProject` returns while the asynchronous
`rm` is still walking the folder; for that span a plain entry of an encrypted project's import lies on disk after the
lock answered. Then (draft step 7, offered only as Q1) the answer is a summary unless Q1 (a) is taken. SUCCEEDS
against the draft (short window, real). Mended in C: the listener stays registered until after that removal; a lock
during it removes and holds synchronously; the answer after the `finally` is the locked refusal (R708 I1).

**A6. A `mkdir` of the folder that lands inside `holdPlace`.** `workDir`'s first call dispatched `mkdir(dir)` to the
thread pool; the lock's `holdPlace` runs `rmSync(dir)` (nothing yet), the pool thread then creates `dir`, then
`writeFileSync(wx)` fails EEXIST (a folder is there) and is swallowed. Result: a folder at `dir`, name held, no empty
file. The `mkdir` resolves; the draft sets `made = true` and hands `dir` to the adapter. Archive and database readers
then meet an aborted signal (`abandonable` rejects without starting), so nothing is unpacked; but `zotero-web.ts:1070`
makes `dir/zotero-web` without looking at the signal. Outcome: an empty folder (no content) after the lock until the
`finally` releases the place. Nothing plain of the person's is exposed, but "after the lock, nothing is made" is
false and a later writer would find a folder, not the held file. SUCCEEDS in its narrow form against the draft.
Mended in C: after the `mkdir` resolves, `cutAtLock` is checked again; if set, `holdPlace(dir)` once more (no
unpacking into this name can be in flight yet: this is its first `workDir`) and the callback rejects with the lock's
reason. The same race exists in `Run.ensureWorkDir` (H, point 3).

**A7. A database copy in flight at the lock** (Zotero/Calibre). Not counted as an unpacking. Its folder goes with
`dir`; open handles write to unlinked files (macOS, Linux); new opens and the non-recursive `mkdir` fail under the
empty file or, after release, with ENOENT; `onLate` removes its folder. It cannot re-create `dir`. Holds in both
(same as FR-825). Windows: R919 point (an open handle may stop the removal).

**A8. A late unpacking releases the place before the dry scan's `finally`.** The extraction fails fast (ENOTDIR) →
`removeLateUnpacking` → `releasePlace` while the generator is still unwinding. Any writer left with a recursive
`mkdir` under `dir`? Only the extraction itself (already answered) and `zotero-web` (an adapter with no archives). The
`workDir` guard refuses new work. The `finally` then sees the name not held and does nothing. Holds.

**A9. Two dry scans of one project, or a dry scan and a real run, at one lock.** Distinct names, distinct listeners,
each released by its own end or its own late unpacking; `unpacking` is keyed by name. Holds.

**A10. Lock of a plain project.** Its stop never aborts. Nothing changes; the dry scan returns its summary. Holds.

**A11. Crash with a place held.** The empty file stays; the next writable open's sweep removes it (`batch-` prefix,
`heldTemp` empty in a new process). Holds.

**A12. A file removed while something still reads it.** `holdPlace` unlinks entries the dry scan itself may be
hashing or sniffing. The reader is the dry scan, which then ends with the locked refusal and returns no summary built
from them; no person's file is touched (the archive lies outside the library; `.tmp/batch-dry-<id>` is a fresh,
unguessable name; `rmSync` does not follow a link at the final component; a swapped `.tmp` is FR-858). Holds.

**A13 (FR-856). Merge refused at the recheck, first of three queued items.** Draft: catch → `itemError` → `failed`
with the deny's reason, `denies` +1, placeholder stays dropped; items two and three rechecked and stored; the calling
item (an archive entry at `:2076`) keeps its own outcome; `dropItemCopies` runs for all three. Holds.

**A14. A stop thrown by the recheck's merge** (lock, full disk, pending recovery, closing cut, cancel, a source folder
that does not answer, a copy abandoned because ANOTHER project was locked). `itemError` rethrows each (after
`stopCondition`); the batch ends as that stop ends it today; the rest of the group has no line; resumable (a cancelled
batch is not resumed, but its unstored items have no line and nothing of them is stored, as today when a cancel lands
in the group's revalidation). Holds.

**A15. A lock that wipes the key while the merge's `getSource` decrypts.** `KeyWipedError` is not in `itemError`'s
list. Draft: the item reads `failed` "an unexpected error (KeyWipedError)", the loop goes on; the next read meets the
aborted stop and the batch ends at the lock a moment later. Today the same error reaches the calling item (also a
wrong `failed` line) or ends the batch with an "unexpected" note instead of the lock's. Not a loss (a resume retries a
`failed` item once), but a wrong line in the report. SUCCEEDS as a wrong report line, in both today's code and the
draft; mended in C (Q3 (a)): `stopCondition` turns a `KeyWipedError` into this project's `ProjectLockedError`, so
`itemError`, the group catch, `read` and the run's catch all treat it as the lock.

**A16. A throw after the merge's change committed** (`dedupe.add`, `startProxies`). The item's `merged` line is in
the journal; the catch adds a `failed` line (newest wins); a resume retries it and finds the file already held
(`haveSha`), so nothing is stored twice; a second merge record may be written. Today such a throw gives the CALLING
item that `failed` line instead, and loses the rest of the group. Not reachable in practice (`dedupe.add` is map
writes, `startProxies` an enqueue); the same shape exists at the fallback's and `processItem`'s catches. Does not
succeed in a way that loses or doubles a stored file; listed (H, point 8).

**A17. Two items refused in one recheck.** Two `failed` lines, two deny audits (one per refused change), `denies`
+2. No double count: the mutation audits, `itemError` counts once. Holds.

**A18. Crash after the refusal, before the `failed` line is written.** The line was only in `this.pending`; the batch
on disk is not finished; the resume retries the item; one deny audit per attempt. Nothing stored. Holds.

**A19. `namedTags` inside the recheck's merge calls `checkpoint`, which calls `flush`.** Nested: `this.group` is
already empty, so the nested flush is a no-op; `saveRecord` writes `this.pending` (a `failed` line queued earlier in
the loop included). No line is written twice: `checkpoint` slices what it wrote. Holds.

**A20. `this.group` emptied before the loop, then a stop.** The unprocessed rest and `still` are dropped from this
run, their placeholders left in the batch's own dedupe map, which nothing consults after a stop (the after-stop flush
finds the group empty). A resume takes them up; an item merged before the stop has its line and is passed by. No
item stored twice. Holds (Q4 (a)).

**A21. FR-849's drop for the item failed at the recheck.** `flush` reaches `dropItemCopies` because `flushInner`
returns; the item's files are only those inside the work folder by spelling (Zotero Web downloads), not owned by
another item, no outstanding read, not after the lock; overwritten when a destruction runs in the project. The refused
merge rolled back, so nothing stored reads those files. Holds.

**A22. A destruction of the merge target between match and change.** `getSource` or `readSource` throws
`NotFoundError` → the item's `failed` line "an unexpected error (NotFoundError)"; the resume stores it as new (the
match is gone). Holds (Q2).

---

## C. THE FINAL DESIGN

### C.1 FR-831: `packages/library/src/import/bulk/run.ts`, `dryRun` (`:3287-3446`)

Imports already present: `activeTemp`, `heldTemp`, `holdPlace`, `releasePlace` (`:107`), `unpackingInFlight`
(`:156`). Order of steps:

1. After `name`, `dir`, `made` (`:3306-3308`), two locals: `cutAtLock = false`; `atLock()`: `cutAtLock = true`,
   `activeTemp.delete(name)`, `holdPlace(dir)` (the three steps of `Run.cleanupAtLock`, same order).
2. Immediately before `try` (`:3322`): `lockStop.addEventListener("abort", atLock, {once: true})`.
3. First statement inside `try`: if `lockStop.aborted`, throw `locked()` (A3).
4. `workDir` callback:
   a. If `cutAtLock` or `lockStop.aborted`: reject with `lockStop.reason` (a `ProjectLockedError`).
   b. If not `made`: `activeTemp.add(name)`; `await mkdir(dir, recursive, 0o700)`, any rejection of it turned into
      `lockStop.reason` when `cutAtLock` is set by then (else rethrown as is).
   c. NEW against the draft (A6): if `cutAtLock` is set now: `holdPlace(dir)` again, then reject with
      `lockStop.reason`. Only then `made = true`.
   d. Return `dir`.
5. `catch` unchanged (`:3437-3439`).
6. `finally`, in this order (changed against the draft, A5):
   a. `activeTemp.delete(name)` (R729 N2: the name first).
   b. If not `cutAtLock` and `made`: `await fsp.rm(dir, recursive, force)`, errors swallowed. The listener is STILL
      registered: a lock during this removal holds the place synchronously.
   c. `lockStop.removeEventListener("abort", atLock)`.
   d. If `cutAtLock` (read now, after b): if `heldTemp.has(name)` and not `unpackingInFlight(name)`:
      `releasePlace(dir)`. Else nothing: the last late unpacking releases it (`scan.ts:293-295`), or it already has.
   No second `holdPlace` here while an unpacking is in flight (unlike `Run.cleanup`): a dry name is never reused,
   and a second `holdPlace` would open a gap between its removal and its empty file (H, point 2).
7. After the `try/finally`, before `return summary`: if `lockStop.aborted`, throw `locked()` (R708 I1; was the
   draft's Q1; A5).

`packages/library/src/tmp-registry.ts`: comments only (`:2-3`, `:20-22`: `batch-dry-*` is the dry scan's folder, held
at a lock like `batch-*`). No code.

Not changed: `scan.ts`, the adapters, the route (`apps/library-service/src/routes/import.ts`), every sentence.
Nothing of FR-849 follows: the dry scan stores nothing (no `dropStored`/`dropItemCopies`); `holdPlace` and
`releasePlace` act on the spelled path and on base names, which are the same in both spellings; `workReal` exists
only to compare adapter-handed paths, which the dry scan never removes. Decision 38 is untouched.

### C.2 FR-856: `packages/library/src/import/bulk/run.ts`

1. `flushInner` (`:2161-2173`), the recheck loop only, per item, in order:
   a. `dedupe.dropPending([q.placeholder])` (unchanged).
   b. `e = await this.recheck(q, dedupe)` inside `try`; in `catch`: `e = this.itemError(q.item, caught)`. `itemError`
      rethrows the batch's stops unchanged (they leave `flushInner`, as today); every other error becomes the item's
      `failed` line (queued in `this.pending`; a `PolicyDeniedError` counted once in `denies`).
   c. If `e`: `this.latest.set(q.item.key, e)` (a failed item's placeholder is NOT put back). Else, unchanged:
      placeholder back, `still.push(q)`.
   Then everything after the loop as today (`queued = still`, revalidation, the group's store or its fallback).
2. `flush`'s comment (`:2108-2111`): "failed at the recheck" joins the list of final lines. Code comment only.
3. Q3 (a), recommended, its own commit so it can be dropped: `stopCondition` (`:1420-1425`) gains, before its
   `SourceAbandonedError` test: a `KeyWipedError` (`isLockedRefusal` and not already a `ProjectLockedError`) becomes
   `new ProjectLockedError(this.projectId)`. Every caller (`read`'s `lost`, `itemError`, the group catch, the run's
   catch at `:1286-1288`) then treats it as the lock. No new sentence (the lock's own note). Without Q3 (a), C.2.1
   alone is still right: the wrong line of A15 stays, as today.

Not changed: `this.group = []` stays at `:2159` (Q4); `recheck`, `merge`, `mergeInner`, `changeSource`, `itemError`'s
list, the group catch, the fallback loop, the callers of `flush`. Each store stays its own governed change through
`importChange`/`createSources` with the R26 marker; the `failed` line rides in the next such change or checkpoint,
as every queued line already does.

---

## D. WHAT EACH BAD MOMENT DOES (final design)

### D.1 FR-831

| Moment | End state |
|---|---|
| Lock before `dryRun` | Refused at `:3299`; nothing made. |
| Lock during `refuseLibrarySource`/`dryRunPolicy`/set-up | C.1.3 throws `locked()`; nothing made or held; listener removed. |
| Lock after the listener, before any `workDir` | Empty file at `dir`, name held; `workDir` refuses; `finally` releases (nothing in flight); nothing left. |
| Lock while the first `mkdir` is in flight | Removed by `holdPlace`, or EEXIST on the file, or (A6) lands in the gap: C.1.4c holds the place again and refuses. Never a folder after `workDir` answers. |
| Lock with entries on disk | Inside `lockProject`, synchronously: folder gone, empty file, name held, not active. |
| Lock with an unpacking in flight | As above; `finally` leaves the place held; the unpacking's late `mkdir -p` fails; its answer or failure releases. Sweeps skip the held name. |
| Lock with a database copy in flight | Its folder gone with `dir`; it cannot re-create `dir`; `onLate` removes its folder; the place may be released before it answers (as FR-825). |
| Lock during `spaceOfScan`/notes | Held at once; `:3436` answers `locked()`; released in `finally`. |
| Lock during the `finally`'s removal | Listener still on: held synchronously; `finally` releases; C.1.7 answers `locked()`. |
| Lock after the listener is removed, before return | C.1.7 answers `locked()`; the folder is already gone. |
| Lock after `dryRun` returned | No listener: nothing written. |
| Plain project | Stop never aborts: unchanged, summary returned. |
| Two dry scans / dry scan and real run | Separate names, listeners and places. |
| Another project's lock | Not this stop: nothing. |
| Crash with the place held | Empty file swept at the next writable open. |
| Crash inside `holdPlace` | Folder gone, no file: nothing to sweep. |
| `holdPlace` cannot remove (Windows, open handle) | Folder stays, no empty file; R919's Windows point, unchanged. |
| Full disk | `holdPlace` frees space; if the empty file cannot be written, the name stays held with nothing in place; a late writer would itself meet the full disk; released at the end as usual. |
| Destruction in the project, at any time | The dry folder holds copies of the person's own archive, nothing of the library; untouched by it. |
| Wizard abandoned by the person | Unchanged: the route's request ends; `ac` is never aborted. |

### D.2 FR-856

| Moment | End state |
|---|---|
| Merge's change refused | One deny audit (the mutation), rolled back (R26); the item's `failed` line with the deny's reason, `denies` +1; the rest of the group stored or reported, each once; the item's work-folder files dropped after the flush. |
| Two refused | Two lines, two audits, `items: 2`. |
| Unexpected error in the merge | The item's `failed` "an unexpected error (<kind>)" with `cause`, debug line; the rest goes on; no deny counted. |
| Target destroyed between match and change | `NotFoundError` → as above (Q2 (a)); a resume stores it as new. |
| Lock (read given up, change refused, key wiped with Q3 (a)) | Passes through; batch ends at the lock with its note; the folder already held by `cleanupAtLock`; the rest without a line; resumable. |
| Full disk | Rolled back; passes; full-disk note; resumable. |
| Pending recovery | Passes; recovery note; resumable. |
| Closing library, suspend | Closing cut passes; batch left paused. |
| Cancel | `AbortError` passes; `cancelled`; the after-stop flush finds the group empty (as today). |
| Source folder not answering, or a copy given up for another project's lock | `SourceFolderNotAnsweringError` passes; its sentence; resumable. |
| Crash during the merge's change | R26: rolled back or kept; the journal line is in the same change. |
| Crash after the refusal, before the line is saved | No line; resume retries once; one audit per attempt; nothing stored. |
| Crash after the line is saved | Resume retries once (`:942-943`); newest line decides. |
| Crash between the group's store and `dropItemCopies` | Work folder swept at the next open. |
| A removal that fails | `dropItemCopies` never throws; left to the archive's end or `cleanup`. |
| Another store in the project at once | `serialStore` orders; `othersStored` triggers the recheck, unchanged. |
| A stop after earlier items of the loop got lines | Their lines are in `this.pending` (saved by the final checkpoint when it can write; otherwise retried on resume); merged ones are in the journal already. |

---

## E. TESTS FIRST

Each is written and seen to fail on `r27-join` 4a42077 before its product line exists. "Catches" names the line of
the mend whose removal makes it fail.

### E.1 FR-831, new file `import/bulk/fr831-dry-lock.test.ts` (Q5)

Set-up copied from `fr825-bulk-lock.test.ts` (encrypted and plain projects, `plainFiles()`, `placeOf(name)`, the
`releasePlace` spy through a `tmp-registry.js` mock, `bulkSpaceSeams.freeSpace`), plus `dryDirs()` (entries starting
`batch-dry-`) and a pass-through `node:fs/promises` mock with a `beforeRm(path)` and an `afterMkdir(path)` hook (as
`fr837-bulk-copies.test.ts:96-`). Calls go through `bulk.dryRun(p.id, adapter)`.

| Name | Asserts | Catches |
|---|---|---|
| D1. "a lock while the dry scan holds an unpacked entry: gone and held when lockProject has returned; the answer is the locked refusal; nothing left after" | Hand-made adapter writes `zip-1/notes.pdf` (MARK) into `ctx.workDir()`, yields it, waits on a gate. Before: `placeOf(dry)` `folder`, `plainFiles()` has it. `lockProject` called, not awaited: at once `placeOf(dry) === "held"`, `heldTemp.has(dry)`, `!activeTemp.has(dry)`, `plainFiles()` `[]`. Gate opened: rejects `BatchRefusedError` with `kind === "locked"` and reason `LOCKED_REFUSAL`; then `dryDirs()` `[]`, not held. | C.1.1-2 |
| D2. "a lock while the unpacking is in flight: the place stays held after the answer until the unpacking has answered, then is freed" | Folder adapter over `b.zip`; `freeSpace` held for the first call on a `batch-dry-` folder. Lock: `held`; dry run rejects locked; still `held`, `isStaleWorkDir(dry) === false`; release the seam: `releasePlace` spy called with the dry path; then `placeOf` `none`, not held, `dryDirs()` `[]`, `plainFiles()` `[]`. | C.1.6d's `!unpackingInFlight` |
| D3. "a lock during the policy step: the scan is never asked; nothing made or held" | `getGovernance` held while `dryRunPolicy` reads it; lock awaited; released; adapter `scan` spy not called; rejects locked; `dryDirs()` `[]`; no `batch-dry-` name in `heldTemp` or `activeTemp`. | C.1.3 |
| D3b. "after the lock, workDir makes nothing" | Adapter yields one fileless item, waits on a gate, then (ignoring its signal) calls `ctx.workDir()`; lock, gate: that call rejected; `afterMkdir` never saw the dry path after the lock; `activeTemp` never regained the name; locked; `dryDirs()` `[]`. | C.1.4a |
| D4. "a plain project: a lock call leaves the dry folder and the dry scan answers its summary" | Plain project, D1's adapter, `lockProject(...).catch()`, gate: summary with 1 item; the entry existed during the hold; afterwards `dryDirs()` `[]`, nothing held. | Pins the stop as the only trigger. |
| D5. "a dry scan that ended before any lock leaves no listener" | Encrypted; `dryRun` of `x.zip` done; `lockProject` awaited; `dryDirs()` `[]`; no `batch-dry-` name held. | C.1.6c |
| D6. "two dry scans of one project and one of another, locked: each place held and freed by its own end" | P two gated adapters, Q one (encrypted, unlocked); lock P: two `held`, Q's `folder`; gates: P's reject locked, Q's resolves; then `dryDirs()` `[]`, nothing held. | Per-call locals. |
| D7. "a lock during the dry scan's own last removal: nothing plain once lockProject has returned; the answer is the locked refusal" | Adapter writes `copy.bin` (MARK) at the root of `workDir` and yields a fileless item, never removing it; `beforeRm` holds the removal of the dry folder; then `lockProject` called (not awaited): at once `plainFiles()` `[]` and `placeOf(dry)` is `held`; release `rm`: rejects locked; `dryDirs()` `[]`, not held. | C.1.6 order (listener kept through 6b) and C.1.7 |
| D8. "a mkdir of the dry folder that lands inside the lock's removal: no folder after workDir answers" | `afterMkdir` on the dry path: calls `lockProject` (sync abort → `holdPlace` writes the file), then removes the file and makes an empty folder at the path (the thread-pool landing of A6). Adapter records `placeOf(dry)` right after its `workDir()` settles: rejected, and `placeOf` `held` (not `folder`); locked; nothing left. | C.1.4c |

### E.2 FR-856, new `describe("FR-856, a merge refused at the recheck")` in `import/bulk/fr837-bulk-copies.test.ts`

The `repo.js` mock (`:62-79`) gains `importChange` wrapped: for `opts.op === "import.merge"` a test may run a
function before it and after its rejection (rewrite `governance.yaml` to refuse the capture, then write it back, as T5
does from `:676`, so the refusal is the REAL governed one with its own audit), or throw an injected error instead.
Common set-up: merge mode; queued `q1`, `q2`, `q3` (Zotero-Web-like files in the work folder, reference metadata, as
T7 from `:1340`); the refused item carries DOI D; before the archive entry `a4` is yielded, another writer stores (in
`serialStore`) a source with DOI D and other bytes, so `a4`'s flush (`:2076`) sees `othersStored`.

| Name | Asserts | Catches |
|---|---|---|
| R1 (three runs: refused first, middle, last). "a merge refused at the recheck: that item fails with the refusal's reason; the others and a4 are stored; one line each" | `finished`; raw journal: q1, q2, q3, a4 once each; the refused one `failed` with the deny event's reason; the others `created`/`needs-review` with bytes stored; no other line has that reason; counts `failed: 1`, `merged: 0`; governance `{action: "store", result: "deny", reason, items: 1}`; exactly one audit event with `decision.result === "deny"` and `details.op === "import.merge"`; no `deniedByRules`. | C.2.1b |
| R2 (one run per stop). "a stop thrown by the merge at the recheck ends the batch as that stop does; no item of the group gets a line" | Injected: `ENOSPC`; `RecoveryPendingError`; `ProjectLockedError(p.id)`; `SourceAbandonedError(new ProjectLockedError(p.id), "copy")`; `SourceAbandonedError(new ProjectLockedError("other"), "copy")` (→ folder sentence); `LibraryClosedError`; `LookupCancelledError`; `BatchSuspendedError`; `SourceFolderNotAnsweringError`; `AbortError` with a cancel. Each: state and note as the same error thrown by the GROUP store gives today; q1-q3 no line; no `items` governance entry; no debug line `bulk import item failed`. | `itemError`'s rethrows through the new catch |
| R2K (only with Q3 (a)). "a key wiped during the recheck's merge is the lock" | Injected `KeyWipedError`: batch `failed` with "The project was locked during the import; unlock it and resume the batch."; q1-q3 no line; no `failed` line with cause `KeyWipedError`. | C.2.3 |
| R2L. "a real lock while the refused item's merge reads its file" | Revalidation `realpath` held (`fsHooks.onCall` or the read seam as `bulk-abandon.test.ts:278-317`); `lockProject` on an encrypted project; batch ends at the lock; no line for q1-q3; work folder held or gone. | Same as R2, by a real stop. |
| R3. "the item refused at the recheck has its work-folder file removed once the group's store has returned" | `seen.afterEach` when the scan asks past `a4`: the refused item's file gone, as the stored ones'; the person's own files untouched. | `flushInner` returns normally |
| R4. "two refused in one recheck: two lines, two deny events, items: 2" | q1 and q3 match DOIs stored elsewhere, both refused; `items: 2`; two deny events for `import.merge`; q2 and a4 stored; each key once. | One count per refusal |
| R5. "an unexpected error in the merge at the recheck: failed with the unexpected-error sentence and its cause; deny counts untouched" | Injected `TypeError`: `failed`, reason `failedReason("TypeError")`, `cause: "TypeError"`; debug line; no `items` entry; the rest stored. | Only `PolicyDeniedError` feeds `denies` |
| R6. "a stop at the recheck, then unlock and resume: each item imported exactly once" | After R2L: unlock, `resumeBatch` with a fresh copy (as 5f): `finished`; each key's newest line once; no second source for any item; nothing under `.tmp`. | Exactly once across the emptied group |
| R7. "the group stored at the scan's end: a refused merge at the recheck no longer ends the batch" | Other writer stores after the last item is yielded; the flush at `:1281` runs the recheck: `finished` (today `failed` with the deny as note and `deniedByRules`); refused item `failed`; others stored. | C.2.1b at the run level |
| R8. "a refused merge whose item gets new tags: the tags' checkpoint inside the recheck writes the queued lines once" | q1 carries a new tag and is refused; q2 earlier in the group is a same-file duplicate; journal: q2's line once, q1's once. | A19 (no line written twice) |

---

## F. MUTATIONS a reviewer should try (each alone; each must fail by an assertion)

FR-831: drop `addEventListener` (D1); `rmSync` instead of `holdPlace` in `atLock` (D2); release unconditionally in
`finally` (D2); drop the `try`-top check (D3); drop the `workDir` guard (D3b); drop the post-`mkdir` re-check (D8);
move `removeEventListener` back before the removal (D7); drop the after-`finally` lock check (D7); drop
`removeEventListener` (D5); keep the name active in `atLock` (D2: `releasePlace` skips an active name); make
`cutAtLock` module-level (D6).
FR-856: remove the catch (R1); replace `itemError` with a bare `queue(failed)` (R2, R4); count `denies` in the catch
as well (R4: `items: 4`); put the placeholder back in the catch (R1 "first", with q2 sharing q1's DOI: q2 must still
be stored); push the failed item into `still` (R1: two lines); with Q3 (a), map `KeyWipedError` in `itemError` only
(the group-store twin of R2K, if written, and R2K still pass: then the reviewer should check the run's catch too).

---

## G. WHAT DOES NOT CHANGE, with the tests that pin it

- The dry scan's answer at a lock: the locked refusal, never a summary
  (`apps/library-service/src/lock-during-zotero.test.ts` from `:505`, and the other-project and plain-project cases
  after it).
- The real run at a lock: `fr825-bulk-lock.test.ts` 5, 5b, 5c, 5d, 5e, 5f, unedited (Q5 keeps that file untouched).
- The dry scan's results: `bulk.test.ts` dry-run cases, `space.test.ts` (FR-781: the remembered scan dropped at the
  lock), `bulk-abandon.test.ts` (a folder that does not answer refuses the dry run), `zotero-dry-run-journals`,
  `in-library`, `zotero-local`, `refman` and `repo/date-zone` tests that call a dry run.
- The group's own refusal and fallback: `bulk.test.ts:777-` (each item's deny audited once), `disk-full.test.ts`
  (a full disk not retried item by item), `bulk-abandon.test.ts:278-317` (a lock while a group's copy is held).
- The recheck's other outcomes and FR-849: `bulk.test.ts` (one source, one duplicate), `fr837-bulk-copies.test.ts`
  T5, T7, T8, M1, M3, F1, T13, Z1, and the rest of that file.
- Words: none added or changed. Reasons used: the deny's own, `REASONS.*`, `failedReason(kind)`, `LOCKED_REFUSAL`,
  the run's existing stop notes.
- Every library change: one governed, audited, R26-marked change, as before; only which items reach them changes.

---

## H. LEFT OPEN ON PURPOSE (to be listed)

1. Decision 38 (where the dry and real work folders lie): untouched.
2. FR-825's real run, `Run.cleanup` (`run.ts:1049`): when an unpacking is in flight it calls `holdPlace` again on a
   place that already holds the empty file; that removes the file and writes it again, and an extraction's `mkdir -p`
   on the thread pool can land between the two and then write plain entries until it answers. Narrow; found by
   reading; new entry proposed (mend: re-hold only when what lies at the path is a folder).
3. FR-825's real run, `ensureWorkDir` (`:1010-1022`): no re-check after its awaits (A6's race): an empty folder can
   exist after the lock until the run's end. Content-free; same one-line mend as C.1.4c; new entry proposed.
4. FR-825's real run, `run`'s `finally` (`:1326`) removes the lock listener BEFORE the after-stop flush (`:1341`) and
   `cleanup` (`:1345`): a lock during those (a cancel's store of the group in hand under the stall rule) leaves the
   work folder, with Zotero Web downloads, until `cleanup`'s asynchronous removal, after the lock has answered (A5's
   twin). Found by reading, not proved; new entry proposed (FULL: same mend as C.1.6, the listener kept to the end).
5. FR-855 point 3: at a stop thrown in the recheck loop (or anywhere in a flush), the group's files go only at
   `cleanup` (a lock removes them at once). Unchanged here.
6. Windows: `holdPlace` may fail to remove a folder a handle holds open (R919), for the dry scan as for the real run.
7. Deny counts on a resume: `syncRecord` (`:1062-1066`) replaces the record's earlier `items` entries with the resumed
   run's own map, so a first run's denies disappear from the report after a resume. Found by reading, pre-existing,
   not FR-856's; new entry proposed.
8. A throw after a merge's change committed would add a `failed` line after its `merged` line, at the new catch as at
   the two existing ones (A16). Not reachable in practice; listed as a note, no entry asked.

---

## I. QUESTIONS FOR THE COORDINATOR

Q1. KeyWipedError (A15, C.2.3).
(a) Map it in `stopCondition` to this project's `ProjectLockedError`, in this branch, its own commit, test R2K.
(b) Leave it; list a new entry.
Recommendation: (a). One line, no words, and it makes every stop path of the run (not only the new catch) treat a
lock as a lock; without it the mend is still correct but a lock during the recheck's merge writes a wrong line.

Q2. A merge target destroyed or deleted between match and change.
(a) The item reads `failed` "an unexpected error (NotFoundError)", as the import-time merge and the fallback already
do; a resume stores it as new.
(b) Treat a missing target as no match and store the item in the same flush.
Recommendation: (a); (b) changes the duplicate rule on every merge path and deserves its own entry if wanted.

Q3. On a STOP thrown at the recheck, the rest of the group leaves this run (as today).
(a) Keep; a resume takes it up (R6 pins exactly once).
(b) Put the unprocessed rest back into `this.group` before rethrowing.
Recommendation: (a). (b) helps only a cancel and adds a path to test; under a lock, full disk or recovery the after-stop
flush would fail the same way.

Q4. The three FR-825 findings of H points 2-4.
(a) List them as new entries (FULL), for the next round.
(b) Mend them in this branch.
Recommendation: (a). They are in the real run, outside this round's scope; point 4 is the one that matters most and
should be proved by a probe first.

Q5. Where the FR-831 tests live.
(a) In `fr825-bulk-lock.test.ts`, beside 5-5f.
(b) A new `fr831-dry-lock.test.ts`, copying its small helpers.
Recommendation: (b). D7 and D8 need a `node:fs/promises` seam that the FR-825 file does not have; adding one there
would put its untouched tests under a new mock.

No new sentence is needed; no question waits on the owner.
