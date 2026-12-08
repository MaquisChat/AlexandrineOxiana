# FR-831 (the lock half) and FR-856: the dry scan's work folder at a lock, and a merge refused at the recheck (the design)

The code was read in `/home/user/AlexandrineOxiana/.claude/worktrees/kg-join` (branch `r27-join`, commit 4a42077), read
only. Nothing was run. Paths are under `packages/library/src/` unless written in full; the line numbers are those of that
commit and I read each one myself. Bound by: FR-831 and FR-856 (final-review-list.md, entries of 3 and 8 December),
the round's scope (task-R28-scope.md, row `fr-831-856-bulk`; FULL process for both, FR-856 by the critic's finding),
Ruling R852 points 7 and 8, R857 point 7, R866, R896 points 2, 3, R918 (FR-849: an item's own work-folder files go
when its outcome is final, whatever it is), R919 and R920 (the real-path spelling of the work folder), R26.

Lens: the smallest change that truly closes each gap, with a known, bounded end state at every bad moment. Both mends
reuse what is built (FR-825's `holdPlace` / `releasePlace` / `unpackingInFlight`; `itemError` and the fallback loop's
pattern). No sentence a person sees changes. Decision 38 (where the folder lies) is not touched.

---

## 1. WHAT HAPPENS TODAY

### 1.1 FR-825, the real run's `batch-<id>` folder (the model to copy)

- `tmp-registry.ts:17` `heldTemp`, a process-wide set of held names. `:24-26` `isStaleWorkDir(name)`: a name starting
  `capture-`, `worker-`, `batch-` (so `batch-dry-` too) or `find-` is a leftover unless in `activeTemp` or `heldTemp`.
- `tmp-registry.ts:34-46` `holdPlace(path)`: adds the base name to `heldTemp`, `rmSync(path, {recursive, force})`
  (errors swallowed: Windows), then `writeFileSync(path, "", {flag: "wx", mode: 0o600})`: an EMPTY FILE takes the
  folder's place, so a late writer's `mkdir -p` fails (EEXIST / ENOTDIR). Synchronous on purpose.
- `tmp-registry.ts:53-63` `releasePlace(path)`: unless the name is in `activeTemp` again (a resumed run), removes
  what is at the path; then drops the name from `heldTemp`.
- `repo/projects.ts:708-716` `lockStopOf`: the project's lock stop. It aborts (reason `ProjectLockedError`) at the lock
  of an ENCRYPTED project, from inside `lockProject`, listeners run synchronously; an already-aborted signal is handed
  out while the project is locked or a lock of it is pending; a plain project's stop never aborts.
- `import/bulk/run.ts:1131-1134` `Run.run`: takes the stop and registers `cleanupAtLock` (`once`) before anything
  else is awaited. `:1030-1036` `cleanupAtLock`: `cutAtLock = true`, `activeTemp.delete(workName)`,
  `holdPlace(<lib>/.tmp/batch-<id>)`, made or not yet made (test 5e).
- `run.ts:1010-1022` `ensureWorkDir`: refuses with `ProjectLockedError` once `cutAtLock` (R852 7).
- `run.ts:1326` the listener is removed in `run`'s `finally` (test 5d: no stray file at a later lock).
- `run.ts:1040-1054` `cleanup`: drops the name from `activeTemp` first; if the name is held: an unpacking still in
  flight keeps it held (`holdPlace` again, for a folder a resumed run made meanwhile), else `releasePlace`; returns.
- `import/bulk/scan.ts:301-306` `unpacking` / `unpackingInFlight(name)`: per work-folder base name, the unpackings that
  have not answered (an abandoned one included). `:327-352` each unpacking counts itself in and out around
  `extractArchive`. `:289-298` `removeLateUnpacking(dest)`: when an abandoned unpacking answers (`onLate`, `:358`) or
  fails (`:348`), removes its `zip-<n>`; if the work folder's name is held and no unpacking is in flight any more,
  `releasePlace(work)`. This function already works for ANY work-folder name, `batch-dry-<id>` included.
- What the run reports after a lock: `ProjectLockedError`, state `failed` with "The project was locked during the
  import; unlock it and resume the batch." (`:1310-1311`), no item's failure, resumable.
- `dropItemCopies` (`:2332-2355`) returns at once when `cutAtLock` (`:2335`). The real-path spelling `workReal`
  (`:1019`, `:2319`, `:2336`) is only for comparing paths handed by adapters; `holdPlace` uses the spelled path.

### 1.2 FR-831, the dry scan today (time line, `run.ts`)

1. `:3297-3299` the lock stop is taken; a locked project is refused (`BatchRefusedError(LOCKED_REFUSAL, false,
   "locked")`, `:3298`; the words "The project is locked. Unlock it, then try again.", `:698`).
2. `:3301-3303` three awaits (`refuseLibrarySource`, `dryRunPolicy`, nothing guarded by a listener). A lock here is
   only noticed later through the aborted scan signal.
3. `:3306-3307` `name = batch-dry-<newId>`, `dir = <lib>/.tmp/<name>`. `made = false`.
4. `:3323-3337` the adapter's scan with `AbortSignal.any([ac.signal, lockStop])` and a `workDir` callback
   (`:3324-3331`): on first use `activeTemp.add(name)`, `mkdir(dir, {recursive, mode 0o700})`, `made = true`. No check
   of the lock, nothing registered on the lock stop.
5. The scan unpacks archives into `dir/zip-<n>` (`scan.ts:314`, `:341`), copies Zotero/Calibre databases into
   `dir/zotero-<hex>` (`zotero-local.ts:428-441`, `sqlite-copy.ts:177-178`), and a Zotero Web scan makes the empty
   `dir/zotero-web` (`zotero-web.ts:1069-1070`; the dry scan downloads nothing, `:1167`). These are plain copies of the
   person's archive entries and databases.
6. `:3345-3429` the loop reads each item (stat, type, PDF metadata, hashes), `:3432-3435` notes and `spaceOfScan`.
7. At a lock (encrypted project): the scan signal aborts; an unpacking in flight is ABANDONED (`scan.ts:316-320`), it
   goes on in the background until it answers; the scan throws; `:3437-3439` the catch answers `locked()`.
8. `:3440-3444` `finally`: `activeTemp.delete(name)`, then `if (made) await fsp.rm(dir, recursive)`.

The gap: between the lock (step 7) and the `finally` (step 8) the folder and its plain entries stay; nothing removes
them inside `lockProject`. And after step 8 an abandoned unpacking that answers late re-creates `dir/zip-<n>` (its
extraction makes its folders with `mkdir -p`, `extract/zip.ts:264`, `:290`) and writes an entry: `removeLateUnpacking` then removes `zip-<n>` and, since the name is
neither held nor active, `rmdir(dir)` (`scan.ts:297`); but if the late writer is still writing, or its removal fails, a
plain entry stays until the next sweep (repository open, `repo/repo.ts:596-599`, or an unlock's sweep). The sweep in
between does not skip the name (not active, not held). That is FR-831.

### 1.3 FR-856, the group's store today (time line, `run.ts`)

1. `:2069-2073` `importItem`: an item that is not located and not an archive entry is queued in `this.group` with a
   placeholder in the batch's duplicate map; at `GROUP` items `flush()`. Other callers of `flush`: `:2076` (a
   located or archive item, before its own store), `:1898`, `:1933`, `:1941` (a match with a queued placeholder, or a
   merge decided at import), `:1395` and `:2539` (an update or back-fill), `:1558` (a Zotero mark), `:1070`
   (`checkpoint`), `:1281` (end of the scan), `:1341` (after a stop; errors swallowed).
2. `:2113-2117` `flush`: `queued = this.group`; `serialStore(..., flushInner)`; only if that returns,
   `for q of queued: dropItemCopies(q.item)` (FR-849).
3. `:2155-2160` `flushInner`: `this.group = []` BEFORE anything else can fail.
4. `:2161-2173` only when another store ran in the project since this run's last turn (`othersStored`, `:2127-2133`):
   for each queued item: `dropPending(placeholder)`, `await recheck(q)`; an outcome → `latest.set`; null → placeholder
   back, `still.push(q)`. NO catch.
5. `:2140-2153` `recheck`: same file now stored → `queue(duplicate)`; a certain DOI/ISBN match → `skip`:
   `queue(duplicate)`; `merge` and not doubted → `this.merge(...)` (`:2151`): `mergeInner` (`:2481-2512`): revalidate
   (reads, abandonable at a cancel or lock), `repo.getSource`, `namedTags` (each its own change), `planProxies`,
   then `changeSource` (`:2750-2794`): ONE governed change through `importChange` (R26 marker, audit, journal line in
   the same change). A refused change throws `PolicyDeniedError` (its deny audited by the mutation); nothing catches it
   on the way (`changeSource`, `mergeInner`, `merge`).
6. The throw leaves the recheck loop. The items after it are never rechecked; the items already pushed to `still` are
   never stored; `this.group` is already empty, so no later flush in this run stores them. None of them gets a line.
   Their placeholders stay in the duplicate map.
7. Where the throw lands depends on the caller of `flush`:
   - `importItem` (`:2073`, `:2076`, `:1898`, `:1933`, `:1941`) → `processItem`'s catch (`:1409-1411`) →
     `itemError(callingItem, err)`: the CALLING item reads `failed` with the merge's reason, and `denies` counts one
     deny for it (`:1503-1505`), although that item's own store was never tried (for `:2073` the calling item is itself
     one of the lost group's items).
   - `checkpoint` (`:1070`) or the end of the scan (`:1281`) → the run's catch (`:1286-1321`): the whole batch ends
     `failed` with the deny reason as its note and `deniedByRules` set (`:1317`).
   - `backfillOnly` (`:2539`) → its catch swallows `PolicyDeniedError` (`:2554-2556`): the item reads "unchanged" and
     the lost group is silent.
   - `:1341` swallowed.
8. `:2227-2254` by contrast, when the GROUP change is refused, the fallback stores each item on its own
   (`createOne`, whose `createOneInner` runs the same `recheck`, `:2263-2266`) inside a per-item `try/catch` →
   `itemError` (`:2245-2253`). So a merge refused at the recheck of the fallback path already becomes that item's own
   `failed` line; only the group's recheck loop lacks it.
9. `itemError` (`:1497-1523`): `stopCondition` (`:1420-1425`, a given-up read becomes its stop: lock, closing cut,
   cancel; a copy given up because ANOTHER project was locked, or a wait the person stopped, becomes
   `SourceFolderNotAnsweringError`); rethrows `SourceFolderNotAnsweringError`, `ProjectLockedError`, a full disk
   (`isDiskFull`), `RecoveryPendingError`, `AbortError`, a closing cut (`isClosingCut`, `:748`: `LookupCancelledError`,
   `LibraryClosedError`, `BatchSuspendedError`); `PolicyDeniedError` → `denies[reason]++` and `failed(reason)`;
   `UnsafeFileError` → `failed(REASONS.unsafe)`; anything else → `failed(failedReason(cause))` with `cause`, and a
   debug line `bulk import item failed: ...`. The failed line is QUEUED in `this.pending` (`queue`, `:1620-1624`) and
   written in the next change's journal append or at the next checkpoint.

Checked against every stop the run knows (`run`'s catch `:1286-1321` and the group catch `:2232-2240`): the run ends on
a cancel (AbortError), a closing cut, a lock, a full disk, a pending recovery, a source folder that does not answer,
a batch-level refusal (`BatchRefusedError`, only from preflight/start, never from a merge) and anything unexpected
(`stoppedNote`). `itemError`'s rethrow list equals the group catch's list exactly. One gap shared by every caller
of `itemError` (not new, not FR-856's): a `KeyWipedError` (a lock wiped the key mid-read, `repo/errors.ts:54-61`
`isLockedRefusal`) is not in the list; it would read as an unexpected failure of the item. Question Q3.

---

## 2. THE DESIGN

### 2.1 In words

FR-831: the dry scan does for `batch-dry-<id>` exactly what `Run` does for `batch-<id>`. A listener on the project's
lock stop, registered before the scan starts, removes the folder inside `lockProject` and puts the empty file in its
place (`holdPlace`), made or not yet made; after the lock the `workDir` callback makes nothing. At the end of the dry
scan the listener is removed; if the lock took the folder, the place is released only when no unpacking into it is
still in flight; otherwise the unpacking that answers last releases it (`removeLateUnpacking`, already built). The dry
scan answers after a lock exactly as today: the locked refusal, never a summary. Nothing of FR-849 has to follow (2.4).

FR-856: the group's recheck loop gets the per-item catch the fallback loop has. An error of one item's recheck goes
through `itemError`: the batch's stops pass through unchanged (and end the batch as today, the group's items without a
line, resumable), every other error becomes that item's own `failed` line (a refusal counted once in the policy-denial
counts) and the loop goes on with the next item. The rest of the group is then stored or reported as before.

### 2.2 FR-831, file by file

`packages/library/src/import/bulk/run.ts`, `dryRun` (`:3287-3446`). Imports already present: `activeTemp`, `heldTemp`,
`holdPlace`, `releasePlace` (`:107`), `unpackingInFlight` (`:156`). In this order:

1. After `name` and `dir` (`:3306-3307`), two locals:
   - `let cutAtLock = false;`
   - `const atLock = (): void => { cutAtLock = true; activeTemp.delete(name); holdPlace(dir); };`
     (the same three steps as `Run.cleanupAtLock`, `:1033-1035`, in the same order).
2. Immediately before `try` (`:3322`): `lockStop.addEventListener("abort", atLock, { once: true });`
3. First statement inside `try`: `if (lockStop.aborted) throw locked();` A lock during the three awaits of step 1.2.2
   aborted the stop before the listener existed (an aborted signal never fires again): nothing is made, the scan is
   never asked, the answer is the locked refusal. (Today the scan would start on an aborted signal.)
4. The `workDir` callback, first statement: `if (cutAtLock || lockStop.aborted) throw lockStop.reason;` (a
   `ProjectLockedError`; every adapter already treats an error there as the scan's stop, and the catch at `:3437-3439`
   answers `locked()`). Then as today: `activeTemp.add(name)`, `mkdir`, `made = true`. A `mkdir` already dispatched when
   the lock comes either ran before `holdPlace` (its folder is removed by it) or after it (EEXIST on the empty file:
   the callback rejects).
5. `catch` unchanged.
6. `finally`, in this order:
   - `lockStop.removeEventListener("abort", atLock);` (test 5d's twin: no stray file at a later lock)
   - `activeTemp.delete(name);` (R729 N2: the name first)
   - `if (cutAtLock) { if (heldTemp.has(name) && !unpackingInFlight(name)) releasePlace(dir); }` (an unpacking in
     flight leaves the place held; its own late answer releases it through `removeLateUnpacking`, `scan.ts:293-295`;
     if it already answered, the name is no longer held and nothing is left to do)
   - `else if (made) await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});` (unchanged)
   Deliberate difference from `Run.cleanup` (`:1049`): no second `holdPlace` while an unpacking is in flight. That
   call exists for a resumed run that made a folder under the same name; a dry name is new each time and is never
   reused, and a second `holdPlace` would open a gap of one `rmSync` between removal and re-creation of the empty file
   in which a late `mkdir -p` could land.
7. Optional, Question Q1: after the `try/finally`, before `return summary`: `if (lockStop.aborted) throw locked();`
   (a lock during the `finally`'s `await fsp.rm` today returns a summary of a project that is locked by then).

`packages/library/src/tmp-registry.ts`: comments only (`:2-3` and `:20-22` name `batch-dry-*` as one of the dry scan's
folders, held at a lock like `batch-*`). No code.

Nothing else changes: `scan.ts`, the adapters, the route (`apps/library-service/src/routes/import.ts:97-99`), the words.

### 2.3 FR-856, file by file

`packages/library/src/import/bulk/run.ts`, `flushInner` (`:2161-2173`), the recheck loop only:

```
for (const q of queued) {
  dedupe.dropPending([q.placeholder]);                // unchanged: its own placeholder must not match itself
  let e: JournalEntry | null;
  try { e = await this.recheck(q, dedupe); }
  catch (caught) { e = this.itemError(q.item, caught); }   // NEW: rethrows the batch's stops; else the item's line
  if (e) this.latest.set(q.item.key, e);
  else { dedupe.addPending(q.placeholder, candidateKey(q.r, q.prep.shas)); still.push(q); }
}
```

What each piece does, in order:

1. `itemError(q.item, caught)` maps a given-up read to its stop (`stopCondition`), then rethrows exactly the batch's
   stops: a lock, a full disk, a pending recovery, a closing cut (closing library, a suspend, a lookup cut by the close),
   a cancel (AbortError), a source folder that does not answer. These leave `flushInner` as today: the batch stops
   with its own note, the group's items keep no line (a resume takes them up again). Nothing is added to
   `latest`/`pending` for them.
2. Any other error becomes the item's `failed` line, queued in `this.pending`: a `PolicyDeniedError` (the merge's
   change refused; its deny already audited ONCE by the mutation) with its own reason and `denies[reason] += 1`; an
   `UnsafeFileError` with `REASONS.unsafe`; anything else with `failedReason(cause)` and `cause` and the debug line. All
   existing sentences.
3. The failed item's placeholder stays dropped (it was dropped before the recheck; the catch does not put it back):
   the item is final and not stored, so a later item with the same file or identifier is not held up by it.
4. The loop goes on with the next item; then `queued = still`, the revalidation loop, and the group's store (or its
   fallback, item by item) exactly as today. Each remaining item ends with one line: duplicate, merged, failed at the
   recheck, failed at revalidation, stored in the group, or stored/failed one by one.
5. `flushInner` returns normally, so `flush` (`:2116`) runs `dropItemCopies` for every queued item, the failed one
   included: its outcome is final (R918, FR-849), its own work-folder files (a Zotero Web download) go, overwritten if a
   destruction is in progress in the project, never a file outside the work folder, never while the lock holds the
   folder (`:2335`). The merge refused rolled back (R26), so nothing of it was stored and nothing reads those files.
6. The comment of `flush` (`:2108-2111`) gains "failed at the recheck" in its list of final lines. No other line.

Not changed, on purpose:
- `this.group = []` stays where it is (`:2159`). With the catch, a non-stop error no longer leaves the loop, so no item
  is lost by that emptying. On a stop, putting the rest back into `this.group` would only make the run's last flush
  (`:1341`, after a stop) try them again under the same stop; the batch is ending, its items have no line, and a
  resume takes them up. Question Q4 keeps the option.
- `recheck`, `merge`, `mergeInner`, `changeSource`, `itemError`, the group catch and the fallback loop.
- The caller that used to read the merge's reason (`:2073`, `:2076`, `:1898`, `:1933`, `:1941`) now gets its own
  outcome; `checkpoint` and the scan's end no longer end the batch `failed` with `deniedByRules`; `backfillOnly` no
  longer swallows a lost group. All three follow from the one catch; nothing is changed at those callers.

### 2.4 Does anything FR-849 built have to follow?

- FR-831: no. The dry scan stores nothing, so it has no `dropStored` / `dropItemCopies` and no per-item drop; its
  archives' `zip-<n>` go at each archive's end (`scan.ts:389-392`). `holdPlace(dir)` and `releasePlace(dir)` act on
  the spelled path: a library reached through a symbolic link resolves its ancestors to the real folder, the final
  component `batch-dry-<id>` is removed as itself (Node's `rm` does not follow a link at the final component, so a
  link swapped in there is removed, not followed); `heldTemp` and `unpacking` are keyed by base name, which is the
  same in both spellings. The real-path spelling (`workReal`) exists only to compare adapter-handed paths with the
  work folder; the dry scan makes no such comparison for removal. FR-858 (a swapped middle folder) is listed and
  unchanged.
- FR-856: `dropItemCopies` is reached for the failed item through the existing `flush` loop (2.3 point 5); it already
  checks the spelling, the outstanding reads, the owner of each file and the lock. Nothing changes in it.

---

## 3. WHAT EACH BAD MOMENT DOES

### 3.1 FR-831

| Moment | End state |
|---|---|
| Lock before `dryRun` is called | Refused at `:3299`, nothing made (unchanged). |
| Lock during `refuseLibrarySource` / `dryRunPolicy` / the dedupe set-up | Listener not yet registered; step 3 throws `locked()` inside the `try`; `made` false; `finally` removes the listener, nothing held, nothing made. Answer: locked refusal. |
| Lock after the listener, before `workDir` was first called | `holdPlace` puts an empty file at `dir` (as 5e); `workDir` refuses; scan ends; `finally`: no unpacking in flight → `releasePlace` → no entry left, name not held. |
| Lock while `mkdir(dir)` is in flight | Either removed by `holdPlace` or EEXIST on the empty file; never a folder after the lock. |
| Lock with the folder made and entries in it | Inside `lockProject`, synchronously: folder and entries removed, empty file in place, name held, not active. `lockProject` returns with nothing plain under the library. |
| Lock while an unpacking is in flight | As above; the unpacking is abandoned; it can create nothing under the empty file; `finally` leaves the place held; when it answers (or fails), `removeLateUnpacking` removes its `zip-<n>` (nothing) and releases the place. Every sweep skips the held name meanwhile. |
| Lock while a Zotero/Calibre database copy is in flight | Its folder removed with `dir`; its open files unlinked; any later file or folder it makes fails (its `mkdir` is not recursive, `sqlite-copy.ts:178`); its `onLate` removes its folder. Not counted as an unpacking (as in FR-825): the place may be released before it answers, and it still cannot re-create `dir`. |
| Lock during `spaceOfScan` / the notes (folder made, no archive open) | Folder removed and held at once; answer `locked()` at `:3436`; place released in `finally`. |
| Lock after the `:3436` check, during the `finally`'s `rm` | Today and with this design: the listener is gone, the `rm` removes the folder; the summary is returned although the project is locked by then. Question Q1 (one line closes it). |
| Lock after `dryRun` returned | Listener removed: nothing written (test D5). |
| A plain project and a lock call | Its stop never aborts: nothing changes (test D4). |
| Two dry scans of the same project at a lock | Two names, two listeners, two held places, each released by its own end or its own late unpacking. |
| A dry scan and a real run of the same project at a lock | Two names (`batch-dry-<a>`, `batch-<b>`), each held and released by its own owner. |
| A lock of ANOTHER project | That project's stop: nothing here. |
| An unlock's or an open's sweep while the place is held | Skipped (`heldTemp`). After release: nothing left to sweep. |
| A crash (the process killed) with the place held | The empty file stays; the next writable open's sweep removes it (`batch-` prefix, nothing held in a new process). It holds nothing. |
| A crash with the folder made, no lock | As today: the next open's sweep removes the folder (plainly, not overwritten; R896 3: only set-aside folders are overwritten). |
| A crash inside `holdPlace` between its `rmSync` and `writeFileSync` | Folder already gone; no file; nothing to sweep. |
| `holdPlace`'s removal fails (Windows: a file held open) | As FR-825 (`tmp-registry.ts:38-39`): the folder stays and the empty file cannot be written; Windows half waits with FR-825's R919 point. On the Mac the removal of an open file succeeds. |
| A full disk | `holdPlace` frees space; writing an empty file needs an inode only; if even that fails the place is unheld and the folder is gone (nothing plain left). The scan's own full disk answers as today. |
| A destruction in the project before, during, after | The dry scan writes no library file and holds no library content; its entries are copies of the person's own archive outside the library. A destruction does not touch the dry folder; its entries go (unlinked, not overwritten) at each archive's end, at the lock, at the dry scan's end or at the sweep, as today. Not FR-831's lock half; FR-855 holds the copy questions. |
| The person cancels the wizard | The route's request ends; the dry scan has no cancel of its own (`ac` is never aborted); unchanged. |

No transcript, stored file or audit entry is involved: the dry scan writes no audit event (`:3243-3244`) and stores
nothing.

### 3.2 FR-856

| Moment | End state |
|---|---|
| The merge's change refused (rules changed, the location rule) | The mutation audited one deny and rolled back (R26). The item: one `failed` line with the deny's reason, `denies[reason]` +1, its placeholder dropped, its work-folder files dropped after the flush. The rest of the group: rechecked, stored (group or one by one) or reported, each once. |
| Two items of the group refused | Two lines, two deny audits, `denies[reason]` +2; the report's governance line says `items: 2`. |
| An unexpected error in the merge (a torn file, a source deleted or destroyed meanwhile: `NotFoundError` from `getSource` or `readSource`) | The item's `failed` line with the existing "an unexpected error (<kind>)" sentence and its cause; debug line; the rest goes on. Same as the merge decided at import (`:1942` → `itemError`) and the fallback. Question Q2 for the destroyed target. |
| A lock during the merge (its revalidation read given up, or the change refused because the key is gone) | `ProjectLockedError` passes through: the batch ends as at any lock; the lock has already taken the work folder (`cleanupAtLock`); no line for the group's remaining items; resumable. A lock that waits for the running change (`pendingLocks`) lets the change finish first. |
| A full disk during the merge's copy | The change rolls back (R26); the error passes through; the batch stops with its full-disk note; the group keeps no line; resumable. |
| A pending recovery (a change elsewhere could not be undone) | Passes through; the recovery note; resumable. |
| The library closing, a suspend | A closing cut: passes through; the batch is left paused. |
| A cancel | AbortError passes through; the batch ends cancelled; the after-stop flush (`:1341`) finds the group empty (as today). |
| A source folder that stops answering (or a copy given up because another project was locked) | `SourceFolderNotAnsweringError` passes through; the batch stops with its sentence; resumable. |
| A crash during the merge's change | R26 marker: rolled back or kept at the next open; the journal line is in the same change, so the item has its line exactly when the merge committed. |
| A crash after the refusal, before the `failed` line was written | The line was only in `pending`: lost with the process. The item has no line; the batch is resumable (it is not `finished`); the resume tries the item again. The first deny's audit event stays (one per attempt, as for any refused change). Nothing was stored. |
| A crash after the `failed` line was written (in the group's change, a later merge's change or a checkpoint) | A resume tries the item once more (`:943`, failed without a source); one more line, the newest decides. |
| A crash between the group's store and `dropItemCopies` | The work folder is swept at the next open (as today). |
| A destruction arriving: before the recheck (the target gone) | The index no longer lists it, so `recheck` finds no certain match: the item is stored as planned. |
| ... during (after the match, before the change) | `NotFoundError` → the item's `failed` line (Q2). Its copies dropped after the flush, overwritten because a destruction runs in the project (FR-837/849). |
| ... after the failed line | Nothing of the item is in the library; its copies are already gone or go at the flush's end (overwritten if the destruction still runs). |
| A file that cannot be overwritten or removed | `dropItemCopies` never throws (F1/T13 pin it); left to the archive's end or `cleanup`, as today. |
| Two at once (another batch or an attach storing in the project) | The project's store queue (`serialStore`, re-entrant) orders them; `othersStored` is exactly what triggers the recheck; nothing changes there. |
| `this.group` emptied before the loop | With the catch, only a stop leaves the loop early. The stop ends the run; its group items have no line; a resume stores them. No item is stored twice: an item merged before the stop has its line in the journal and is passed by on the resume. |

---

## 4. TESTS FIRST

Each test is written and seen to FAIL on `r27-join` 4a42077 before the product line it is for is written. The column
"catches" names the line of the mend whose removal makes the test fail.

### 4.1 FR-831: a new `describe("FR-831, the dry scan's work folder at a lock")` in `import/bulk/fr825-bulk-lock.test.ts`

The file already has the encrypted and plain projects, `plainFiles()`, `placeOf(name)`, the `releasePlace` seam and
`bulkSpaceSeams.freeSpace`; `batchDirs()` already matches `batch-dry-*`. Add a small helper `dryDirs()` (entries
starting `batch-dry-`). The dry scan is called through `bulk.dryRun(p.id, adapter)`.

| Name | Asserts | Catches |
|---|---|---|
| D1. "a lock while the dry scan holds an unpacked entry: the folder is gone and its place held when lockProject has returned; the answer is the locked refusal; afterwards nothing is left" | A hand-made adapter (kind `folder`, location a temporary folder outside the library) calls `ctx.workDir()`, writes `zip-1/notes.pdf` holding MARK into it, yields that item, then waits on a gate and throws if its signal aborted. With the dry scan waiting at the gate: `placeOf(dry)` is `folder` and `plainFiles()` has the entry; `repo.lockProject(p.id)` is CALLED (not awaited) and at once `placeOf(dry) === "held"`, `heldTemp.has(dry)`, `!activeTemp.has(dry)`, `plainFiles()` is `[]`; then the lock awaited, the gate opened: the dry run rejects with a `BatchRefusedError` whose `kind` is `"locked"` and whose reason is "The project is locked. Unlock it, then try again."; `dryDirs()` is `[]`, `heldTemp.has(dry)` false. | 2.2 steps 1-2 (the listener and `holdPlace`): without them the entry is still there when `lockProject` returns. |
| D2. "a lock while the dry scan's unpacking is in flight: its place stays held after the answer until the unpacking has answered, then is freed; the late write finds no place" | Folder adapter over `b.zip` (MARK entry); `bulkSpaceSeams.freeSpace` holds the first call whose folder's base name starts `batch-dry-` (the unpacking's room check, before it writes). Lock; `placeOf === "held"`; the dry run rejects locked; still `placeOf === "held"`, `heldTemp.has`, `isStaleWorkDir(dry) === false`; release the seam; the `releasePlace` seam is told the dry path; then `placeOf === "none"`, not held, `dryDirs()` `[]`, `plainFiles()` `[]`. | 2.2 step 6's `!unpackingInFlight(name)` test: without it the place is freed at the answer (`none` before the seam is released) and the late extraction can make the folder again. |
| D3. "a lock during the dry scan's policy step: the scan is never asked; nothing is made or held" | `vi.spyOn(repo, "getGovernance")` holds the call whose stack includes `dryRunPolicy` (as 5e holds `buildLookup`); lock awaited; released; the adapter's `scan` spy was never called; rejects locked; `dryDirs()` `[]`; no `batch-dry-` name in `heldTemp` or `activeTemp`. | 2.2 step 3 (the check inside the `try`). |
| D3b. "after the lock, the dry scan's workDir makes nothing" | Hand-made adapter: yields one item without a folder, then waits on a gate, then (ignoring its signal) calls `ctx.workDir()` and records whether it resolved. A `mkdir` spy (a `node:fs/promises` mock like `fr837-bulk-copies.test.ts:77-110`, or a spy on `activeTemp.add`) records calls on `batch-dry-*`. Lock, then the gate: `workDir()` rejected, no `mkdir` of the dry folder after the lock, `activeTemp` never regained the name; answer locked; `dryDirs()` `[]`. | 2.2 step 4 (the guard in `workDir`). |
| D4. "a project that is not encrypted: a lock call leaves the dry folder in place and the dry scan answers its summary" | Plain project, D1's adapter, `lockProject` (`.catch` as 5b), the gate opened: the summary has 1 item; during the hold `plainFiles()` had the entry; afterwards `dryDirs()` `[]`, nothing held. | Pins that the mend acts only through the lock stop (a mend that removed the folder on any lock call fails it). |
| D5. "a dry scan that ended before any lock leaves no listener: a later lock writes no stray empty file" | Encrypted project; `dryRun` of `x.zip` completes; `lockProject` awaited; `dryDirs()` `[]`, no `batch-dry-` name held. | 2.2 step 6's `removeEventListener`. |
| D6. "two dry scans of the same project and one of another, locked: both places held and freed by their own ends; the other project's scan answers its summary and its folder is gone afterwards" | Two D1 adapters in project P (each its own gate), one in project Q (encrypted, unlocked); lock P: two `held` places, Q's `folder`; open all gates: P's two reject locked, Q's resolves; then `dryDirs()` `[]`, nothing held. | The per-call locals (a shared flag or a single listener would leave one place). |
| D7 (only if Q1 is answered (a)). "a lock while the dry scan removes its folder at its end: the answer is the locked refusal" | `rm` seam holds the removal of the dry folder; lock; release; rejects locked. | 2.2 step 7. |

Existing sweep behaviour (a held name skipped, an unheld leftover swept) is pinned by FR-825's tests (5c's
`isStaleWorkDir` assertion) and the repository-open sweep tests; D2 asserts it for the dry name.

### 4.2 FR-856: a new `describe("FR-856, a merge refused at the recheck")` in `import/bulk/fr837-bulk-copies.test.ts`

That file already has the archive adapter with queued (non-archive) items and an archive entry that stores the group
first (`archiveOf`, `queued()`, T7 `:1334-1363`), `storedElsewhere`, `existingByDoi`, `linesOf`, the work-folder
checks (`seen.afterEach`) and a `repo.js` mock. The mock gains one hook: `importChange` wrapped so that, for
`opts.op === "import.merge"`, a test can (i) run a function before it (rewrite `governance.yaml` to refuse the capture,
as T5 `:676-689` does) and one after its refusal (write the rules back), so the refusal is the REAL governed one with
its own audit, or (ii) throw an injected error instead of calling it.

Set-up common to R1-R6: merge mode; queued items `q1`, `q2`, `q3` (Zotero-Web-like files in the work folder, as T7's
`one`/`two`, with reference metadata); the item to be refused carries DOI D; before the archive entry `a4` is yielded,
another writer stores (inside `serialStore`) a source with DOI D and other bytes, so `a4`'s own flush (`:2076`) sees
`othersStored` and the recheck finds a certain DOI match.

| Name | Asserts | Catches |
|---|---|---|
| R1 (three runs: the refused item first, middle, last). "a merge refused at the recheck: that item reads failed with the refusal's reason; every other item of the group and the item that stored it are stored; each has exactly one line" | Batch `finished`; journal lines read raw: each of q1, q2, q3, a4 exactly once; the refused item `failed` with the reason of the deny event; the other two queued items and `a4` `created` or `needs-review` with their bytes stored; no other line carries the refusal's reason; counts `failed: 1`, `merged: 0`; the report's `governance` has `{action: "store", result: "deny", reason, items: 1}`; exactly ONE audit event with `decision.result === "deny"` and `details.op === "import.merge"`; the settled result has no `deniedByRules`. | The `try/catch` around `recheck`: without it, "first" loses q2/q3 (no lines) and `a4` reads failed with the merge's reason; "last" loses the items already in `still`. |
| R2 (one run per stop). "a stop thrown by the merge at the recheck ends the batch as that stop does; no item of the group gets a line" | Injected through the hook: `Object.assign(new Error("ENOSPC"), {code: "ENOSPC"})`; `new RecoveryPendingError(p.id)`; `new ProjectLockedError(p.id)`; `new SourceAbandonedError(new ProjectLockedError(p.id), "copy")` (mapped by `stopCondition`); `new LibraryClosedError()`; `new LookupCancelledError()`; `new SourceFolderNotAnsweringError()`; a `DOMException` named `AbortError` with a cancel. For each: the batch's state and note are the ones the same error gives when the GROUP store throws it today (full disk: `failed` + the disk-full note; recovery: the recovery note; lock: `failed` + "The project was locked during the import; unlock it and resume the batch."; closing cut: `paused`; folder: its sentence; abort: `cancelled`); q1, q2, q3 have NO line; `rec.governance` has no `items` entry; no debug line starting `bulk import item failed`. | `itemError`'s rethrows reached through the new catch: a catch that called `queue(failed)` itself, or swallowed, makes q1 read failed and the batch go on. |
| R2L. "a real lock while the refused-item's merge reads its file" | The merge's revalidation `realpath` held (the `fsHooks.onCall`/a read seam as in `bulk-abandon.test.ts:278-317`); `repo.lockProject` on an encrypted project; the batch ends at the lock with no line for q1..q3; the work folder is held/gone (`cleanupAtLock`); after unlock and resume (R6) each item imported once. | Same as R2, by a real stop. |
| R3. "the item refused at the recheck has its work-folder file removed once the group's store has returned (FR-849)" | `seen.afterEach` when the scan asks past `a4`: the refused item's downloaded file no longer exists, nor those of the stored items; the person's own files (if any in the set-up) untouched. | That the flush returns normally (a mend that rethrew after recording, or kept the item in the group, leaves the file until `cleanup`). |
| R4. "two items refused in one recheck: two lines, two deny events, the report counts two" | Both q1 and q3 match DOIs stored elsewhere; both merges refused; `denies` → `items: 2`; two deny audit events for `import.merge`; q2 and a4 stored; each key once. | That each refusal is counted once (a catch that counted in both the catch and `itemError`, or never, fails). |
| R5. "an unexpected error in the merge at the recheck: the item reads failed with the unexpected-error sentence and its cause; the denial counts are untouched" | Injected `new TypeError("x")`: the item's line `failed`, reason `failedReason("TypeError")`, `cause: "TypeError"`; debug `bulk import item failed: kind=TypeError ...`; no governance `items` entry; the rest stored. | That only `PolicyDeniedError` feeds `denies` (a catch that counted every error fails). |
| R6. "a stop at the recheck, then unlock and resume: each item is imported exactly once" | After R2L: unlock with the passphrase, `resumeBatch` with a fresh copy of the source (as 5f): `finished`; every key's newest line once; the formerly refused item merged (rules allow now) or created; the project holds no second source for any item; no stray file under `.tmp`. | The exactly-once property across the emptied `this.group` (a mend that re-queued the rest and stored it after the stop would make a second line). |
| R7. "the group stored by the scan's end (no item calls the flush): a refused merge at the recheck no longer ends the batch" | All items queued, the other writer stores after the last item is yielded (inside the adapter, before it returns), so the flush at `:1281` runs the recheck: batch `finished` (today `failed` with the deny reason as its note and `deniedByRules`), the refused item `failed`, the others stored. | The same catch, at the run level. |

### 4.3 Mutations a reviewer should try (each alone; each must fail by assertion)

FR-831: drop the `addEventListener` (D1); call `rmSync` instead of `holdPlace` in `atLock` (D2: the late write lands);
release unconditionally in `finally` (D2); drop the `try`-top check (D3); drop the `workDir` guard (D3b); drop
`removeEventListener` (D5); move `activeTemp.delete` after `releasePlace` in `finally` and keep the name active in
`atLock` (D2: `releasePlace` skips an active name; place left). FR-856: remove the catch (R1); replace `itemError` by
`this.queue({...failed})` (R2, R4); re-add the placeholder in the catch (R1 "first" with q2 sharing q1's file: q2
must still be stored); put the failed item into `still` (R1: two lines).

---

## 5. WHAT DOES NOT CHANGE

- The dry scan's answer at a lock: `BatchRefusedError(LOCKED_REFUSAL, false, "locked")`, never a summary
  (`apps/library-service/src/lock-during-zotero.test.ts:505-535`: the preview's listing cut at the lock answers the
  locked refusal; a locked project's preview is refused before any request; `:537-570` another project and a plain
  project unchanged).
- The real run's lock behaviour and its held place: `fr825-bulk-lock.test.ts` 5, 5b, 5c, 5d, 5e, 5f, unedited.
- The dry scan's results: `bulk.test.ts:171`, `:2027`, `:2147-2160`, `:2516-2525`, `:2754-2779`; `space.test.ts`
  (incl. FR-781 `:330-` the remembered scan dropped at the lock); `bulk-abandon.test.ts:864-883` (a source folder
  that does not answer refuses the dry run); `zotero-dry-run-journals.test.ts`, `in-library.test.ts`,
  `zotero-local.test.ts`, `refman.test.ts`, `repo/date-zone.test.ts` (their dry runs).
- The group's own refusal and fallback: `bulk.test.ts:777-792` (each item's deny audited exactly once);
  `disk-full.test.ts:319` (a full disk is not retried item by item); `bulk-abandon.test.ts:278-317` and `:296-299`
  (a lock while a group's copy is held: the batch stops on the lock; one copy per file, no "item by item").
- The recheck's other outcomes: `bulk.test.ts:1750-1782` (one source, one duplicate) and `fr837-bulk-copies.test.ts`
  T7 (`:1340`), T8, T5 (a merge refused at import fails the item and drops its entry), M1, M3, F1, T13 (removals that
  fail change nothing), Z1.
- Words: no sentence is added or changed; the reasons used are the deny's own reason, `REASONS.*`,
  `failedReason(kind)`, `LOCKED_REFUSAL` and the run's existing stop notes.
- Every library change stays one governed, audited, crash-safe change through the transaction marker: the merge, the
  group's store and each single store are untouched; the only new behaviour is WHICH items reach them, and the failed
  line rides in the next such change or checkpoint, as every queued line already does.

---

## 6. OPEN QUESTIONS for the coordinator

Q1. A lock that lands while the dry scan's `finally` removes its folder (after the last lock check): today and as
designed the dry scan then answers its summary, although the project is locked by then (R708 I1 says "never a
summary"; the summary holds item names of the person's archive, nothing of the project, and the remembered scan is
already dropped by FR-781).
(a) Add `if (lockStop.aborted) throw locked();` after the `try/finally` (one line, test D7).
(b) Leave it (a window of one `rm`; the folder itself is gone either way).
Recommendation: (a). It is one line, it makes "after a lock, the locked refusal" true without a window, and it needs
no words.

Q2. A merge at the recheck whose target was destroyed or deleted between the match and the change reads
`failed` "an unexpected error (NotFoundError)", as the merge decided at import and the fallback already do.
(a) Keep that (consistent; a resume tries the item once more, and then the match is gone so it is stored as new).
(b) Treat a missing target as "no match" and store the item as planned in the same flush.
Recommendation: (a) for this round: (b) changes the import's decision rule for every merge path, not only the
recheck, and would deserve its own entry (to be listed if wanted).

Q3. `itemError` does not treat a `KeyWipedError` (a lock that wiped the key during a read, `isLockedRefusal`) as the
lock; it would make an item `failed` "an unexpected error (KeyWipedError)" while the batch ends at the lock a moment
later. This is shared by every caller of `itemError`, not new with FR-856.
(a) In `itemError`, map `isLockedRefusal(err)` to `ProjectLockedError` and rethrow (one line; a test with an injected
`KeyWipedError` in R2's table), in this branch.
(b) List it as a new entry and leave `itemError` as it is.
Recommendation: (a) only if the coordinator accepts widening the branch by one line in `itemError` that every item
path shares; otherwise (b). The FR-856 mend is right either way, because it routes through `itemError`.

Q4. On a STOP thrown at the recheck, the rest of the group is dropped from this run (as today), because
`this.group` was emptied first.
(a) Keep: the batch is ending; its items have no line; a resume takes them up (R6 pins exactly once).
(b) Put the unprocessed rest back into `this.group` before rethrowing, so the after-stop flush (`:1341`) may still
store them under a cancel.
Recommendation: (a). (b) only helps a cancel (R721), and the after-stop flush under a lock, a full disk or a recovery
would fail the same way; it adds a path to test for no gain a person sees.

Q5. Where the FR-831 tests live.
(a) In `fr825-bulk-lock.test.ts`, beside 5-5f (its seams and helpers are exactly what D1-D7 need).
(b) A new `fr831-dry-lock.test.ts` copying those seams.
Recommendation: (a).

No new sentence is needed by either mend; no question waits on the owner. Decision 38 is untouched: the folder stays
where it is.
