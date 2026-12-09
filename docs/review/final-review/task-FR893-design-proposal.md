# FR-893 — design proposal: sink writes lost at a rebuild's swap

Read on `.claude/worktrees/kg-join` (head 6f7b3a6; `packages/library/src/index/` has no change since 97d161d, so the
reports' line numbers still hold). Nothing was run. Line numbers below are of that tree.

## (a) How it works today

- `rebuildIndexIfNeeded` (rebuild.ts 753–779): `stale()` (760) is `isIndexStale(...).catch(() => true)`. Not forced and
  not stale: `onChecked(false)`, return (764–766). Else the LIVE file gets the mark `needsRebuild` = "forced"/"stale"
  (768; an existing mark is kept), `onChecked(true)` (769), then up to `MAX_PASSES` = 3 (740) passes; from pass 1 on it
  marks "stale" again (774); after each pass `if (!(await stale())) break` (776). After the loop nothing is marked.
- `rebuildIndex` (316–334) retries `rebuildOnce` on a locked refusal (at most 4 tries).
- `rebuildOnce` (336–478): registers the pass in `RUNNING_REBUILDS` (367; keyed by its tmp file, holds `overtaken`,
  `swapping`, `stop`, `ended`); `readCarried(old)` copies `review_items` from the OLD file (372); new file at
  `library.sqlite.rebuild-<id>` marked "rebuilding" (376); `populate` (377); `beforeComplete` seam (390);
  `deleteMeta(nextDb, needsRebuild)` (392) — the new file goes in UNMARKED; `emptyPassLog`, close (393–394);
  `beforeRename(signal)` seam (396); overtaken check + claim of the swap, one synchronous step (402–407);
  `handle.scrubLog()`, `handle.close()` (409–410); `afterClose` seam (411); rm -wal/-shm (412–413); `openToOverwrite`
  (418); `renameWithRetry(tmp, dest)` (420); `handle.reopen()` (424); old file zeroed (426); `settle()` (428, calls
  `rebuildSeams.onSwapSettled`, synchronous); `reloadUnlocked` (429, `reloadProject` seam, only for unlocked encrypted
  projects); finally `RUNNING_REBUILDS.delete` (473) — i.e. BEFORE the loop's check at 776.
- `populate` (517–635): `computeStamps` FIRST (529), then per project `readdir(Sources)` (592) and one job per source
  (599–611) run in order (618–622; `onProgress` after each job, 621 — a usable seam inside the walk); carried rows then
  review files (623–630); the walk-start stamps written (632–633).
- `isIndexStale` (643–649): any mark → stale; no stamps → stale; else compare recorded stamps with `computeStamps`.
- Sink (sink.ts 121–206): every method writes `handle.db`, the connection current at that moment. `stamp()` (152–156):
  skipped while `holdStamps()`; with a known project `recordProjectStamp` (98–108: reads the meta, AWAITS `stampFor`,
  writes); with an unknown one (`info("")`, e.g. `removeSource` of a row the index lost, 169–171) `recordStamps`
  (87–90) refreshes EVERY project. `indexSource` 158–167, `removeSource` 168–172, `indexProject` 173–176,
  `indexLockedProject` 177–183, `projectUnlocked` 200–204 stamp; `indexReviewItem` 197–199 does not; `purgeProject`
  184–186 is synchronous and TEMP-only.
- `holdStamps`: the service's `stampHold` (state.ts 1035, 1050) is on from the open and released at `onChecked`
  (1134–1136), i.e. before the first pass. The CLI's sink (apps/cli/src/session.ts 108) has no hold.
- Callers: the open (state.ts 1105 `startIndexRebuild(..., { atOpen: true })`, right after `activate` 1103 resumes
  paused batches — the move case); pending-write close/resolve (routes/libraries.ts 608, 627, forced); "Rebuild library
  from folder" (libraries.ts 661); a forced follow-up (state.ts 1187–1189); reconnect (reconnect.ts 911, its own handle,
  no live sink); the CLI `rebuild-index` calls `rebuildIndex` directly (apps/cli/src/commands/maintenance.ts 16: one
  pass, no post-check, no mark).
- Destruction (repo/destroy.ts 164–170): at commit `markRebuildsOvertaken` stops unclaimed passes; its first index hook
  awaits `rebuildDiscardsSettled` and `rebuildSwapsSettled`, so its re-index lands in the file then in place.

The fault in one sentence: the walk-start stamps (529) would detect every change made during the pass, but the new file
enters unmarked (392) and any sink write after the reopen overwrites those stamps with current ones (154/155), so the
check at 776 — and every later check — believes the file.

## (b) Alternatives

### A. Hold stamps for the whole rebuild, mark at the end
Change: a per-handle (or per-root) "rebuild running" flag set by `rebuildIndexIfNeeded` from before the first pass to
after its last check (and by `rebuildIndex` for the CLI); `stamp()` skips while it is set (whatever `holdStamps` says);
after the loop, if the last `stale()` is true, `mark("stale")`.
Cases: addition/deletion/rewrite in the window → the change log moved after 529 → stale → another pass. Closed-connection
failure → same (index error still recorded). All-projects refresh → held. Pass limit → mark left, next open rebuilds.
Crash → the new file holds walk-start stamps, so stale at the next open. Lock/destruction: untouched.
Weak points: relies on every lost sink write being matched by a change-log line of a readable project (a review
resolution, a restore, an unlock are not obviously so); stamps of correct post-swap writes are held too, so any write
anywhere during a pass forces another pass (more passes, more limit hits). Cost: ~25 lines, low risk.

### B. The new file carries the mark; a pass clears it only when no write may have gone to the old file (RECOMMENDED)
Change:
1. `IndexHandle` (index/db.ts 50–120) gets a write ledger: `writes` (monotone count) and `active` (writes in flight),
   with `beginWrite()` / `endWrite()`; and a swap gate: `swapping?: Promise<void>`, set and settled by `rebuildOnce`.
2. `createIndexSink`: every method that writes the persistent file (`indexSource`, `removeSource`, `indexProject`,
   `indexLockedProject`, `indexReviewItem`, `projectUnlocked`) calls `beginWrite()` first and `endWrite()` in a
   `finally`; before each synchronous db step it waits while `handle.swapping` is set (a `while` loop, so the check and
   the db call are one synchronous step); `recordProjectStamp` computes the stamp first, then waits, then reads-merges-
   writes in one synchronous step. `purgeProject` and `checkpointLog` are not counted (TEMP / log only).
3. `rebuildOnce`: take `w0 = handle.writes` at its start (before `readCarried`, 372). At 392 write the mark "stale"
   into the new file instead of deleting it. Set `handle.swapping` with the claim (407), settle it with `settle()`.
   Right after `handle.reopen()` (424), synchronously: `if (handle.writes === w0 && handle.active === 0)
   deleteMeta(handle.db, needsRebuild)`. Expose the outcome on the result (e.g. `dirty: true`) for tests.
4. `rebuildIndexIfNeeded`: unchanged loop (a dirty pass leaves the mark, so `stale()` is true and another pass runs);
   after the last pass, if `stale()` is still true, `mark("stale")` (covers a clean last pass that is stale for another
   reason, e.g. a change made outside the app).
5. New awaited seam `afterSwap?: () => Promise<void>` in `RebuildOptions`, called after `settle()` (before
   `reloadUnlocked`), so a "write after the swap" needs no encrypted project.
Cases: any sink write begun after `w0`, or still running at the reopen, leaves the mark → another pass, which re-walks
the files (additions, deletions, rewrites of title/text/tags/collections, review status — the rows come from the files).
A write during the closed moment waits at the gate and lands in the new file (no "connection is not open", no index
error; still counted, so one conservative extra pass). The all-projects refresh and every post-swap stamp refresh are
harmless: the mark wins in `isIndexStale` (644). Pass limit: the last dirty pass leaves the mark, `openIndexChecked` then
says `needsRebuild: "marked"` and the next open rebuilds; no later write can clear a mark (only a clean pass does).
Crash: before the rename the old file has its mark (768/774); after the rename the new file is marked until the clean
check, so any crash point leaves an index found stale. Lock: nothing is copied or replayed; a locked project's rows come
only from the walk (manifest level) and TEMP is reloaded per key (R30 unchanged); the lock still changes the stamp.
Destruction: an overtaken pass never swaps (402–406, unchanged); a destruction that waits on a claimed swap writes after
`settle()`, after the clean check, into the new file (R871 3, R880 unchanged); its own writes during an unclaimed pass
are counted but that pass is discarded anyway.
Cost: ~70–90 lines of product code, moderate risk (the gate must be placed before each synchronous db step).

### C. Note what the sink touched during the pass and repair it in the new file after the swap
Change: as B's ledger, plus the sink records the source ids (and review item ids, and projects) it wrote between `w0`
and the reopen; after `reopen()` and before `settle()`, the pass re-reads exactly those from disk (or re-walks those
projects) into the new file: a source gone → `removeSource`; present → `indexSource` with the walk's protected rules;
review rows from `review/pending.jsonl`. Then clears the mark.
Cases: all repaired in place without another full pass. But it must itself run the walk's rules for encrypted projects
(manifest rows only, TEMP after), the lock's `still()` checks, and R863 3 for a destroyed text; writes during the repair
need the ledger again (a repair of the repair); a crash mid-repair still needs B's mark. Pass limit hit less often.
Cost: ~200 lines, high risk; it duplicates `populate`'s per-source rules. Worth it only if full passes are too slow
for large libraries — a later optimisation on top of B, not instead of it.

Rejected outright: holding all sink writes back until the swap — the walk can take minutes and the writes run inside
the repository's write queue, so imports and edits would stall for the whole pass.

## (c) Recommendation

B. It stops the false "current" at its source (an unmarked file entering while writes were in flight), it does not
depend on every change moving a change log, it is crash-safe by construction (only a proven-clean pass clears a mark),
it keeps R30/R868/R871/R880 untouched because it copies nothing from the old file, and it is testable with the existing
seams plus one awaited `afterSwap`. The gate also removes the "connection is not open" failures without new words.

Open decisions (suggested answer in brackets):
1. Mark value carried into the new file: reuse "stale", or a new internal value such as "unconfirmed"? [Reuse "stale":
   already documented (rebuild.ts 226), non-partial, no new words. Any mark other than "destroyed-text" makes search
   answers `incomplete` (search.ts 162–165), as already happens during every pass.]
2. A last pass still dirty leaves the mark, so search answers say `incomplete` until the next open or a manual
   rebuild, where today they say nothing and are wrong. Accept, or schedule one more background rebuild once writes
   stop? [Accept; no automatic retry in this fix (any retry rule needs timing). Owner to confirm: it is a changed
   outcome with existing words.]
3. Ledger per handle (`IndexHandle`) or per root (module map, like `RUNNING_REBUILDS`)? [Per handle: every writer of a
   live index in one process goes through the handle the rebuild swaps; a per-root map would need sink.ts to import
   rebuild.ts, a cycle (rebuild.ts 20 imports sink.ts).]
4. Count job-row writes of the worker client (worker-client.ts 1539, 1551, 1574, 1612; refreshJobRows 564, 658), which
   write the index directly, outside the sink? [Yes, same `beginWrite/endWrite` (its `index` is `{ db }`, 258/374: pass
   the handle or a ledger), else list as a separate fault; see (e).]
5. Make the sink's synchronous `purgeProject` a no-op on a closed connection (the lock's "project.lock: connection is
   not open" index error)? [Yes: TEMP of a closed connection is gone and the reopen's TEMP starts empty; two lines.]
6. Extend the service's `stampHold` (M6) to the end of the rebuild? [No: B makes it unnecessary for FR-893; the hiding of
   a change made OUTSIDE the app by a post-swap stamp refresh is covered by step 4's final mark only at the pass limit;
   list the general M6 point separately if wanted.]

## (d) Test list (new file `packages/library/src/index/rebuild-concurrent-writes.test.ts`; kit as in
`destroyed-text-overtaken.test.ts`: `makeKit`, `IndexHandle`, `createIndexSink(handle, { root, keyRing })`,
`rebuildIndexIfNeeded(..., { force: true, rebuild: seams })`; truth = `listSourceIds`/files; view = `search`)

1. added-in-window: `beforeRename` adds S2; `afterSwap` edits S1 (same project) → S2 found by title/text, list = files,
   `isIndexStale` false at the end, result passes = 2.
2. added-mid-walk: `onProgress` after the first job adds S9 (proves `w0` is before the walk) → S9 listed.
3. deleted-in-window: `beforeRename` deletes S2 (to the bin); `afterSwap` edits S1 → S2 not found by title or text-only
   word, not listed.
4. rewritten-in-window, one test each: title edit; text replaced by a shorter one (old-only word not found); tag removed
   (tag-filtered list drops it); collection removed; review item resolved (`review_items.status` not "pending",
   list's needs-review flag gone).
5. write-at-afterClose: `afterClose` starts (does not await) an edit; after the rebuild: the edit is in the index,
   `repo.indexErrors` empty, the edit's promise resolved.
6. all-projects-refresh: `beforeRename` adds S2 in P; `afterSwap` calls `sink.removeSource("unknown-id")` → S2 listed
   after the rebuild (another pass ran).
7. stamp-refresh-cannot-clear: after test 8's dirty end, an edit in P and `sink.removeSource("unknown-id")` →
   `getMeta(needsRebuild)` still set, `isIndexStale` true.
8. pass-limit: `beforeRename` adds a source on EVERY pass → after return: mark "stale" set, `openIndexChecked` gives
   `needsRebuild: "marked"`, a second `rebuildIndexIfNeeded` (no writes) lists every file and clears the mark.
9. clean-pass: no writes → mark cleared, passes = 1 (guards against a check that is always dirty).
10. write-after-swap-not-dirty: only `afterSwap` writes → passes = 1, index correct (writes into the new file count not).
11. crash-after-rename: in `beforeRename`, open the `library.sqlite.rebuild-*` file read-only → its `needsRebuild` is
    "stale" (a crash after the rename leaves a marked index); and a `renameFails` run leaves the old file marked.
12. abort: `signal` aborted in `beforeRename` → old file in place, still marked, a later run repairs.
13. lock-in-window (neighbour): lock the encrypted project at `beforeRename`, and again at `afterClose` → its title and
    text words found nowhere, its rows title "" locked 1, passes ≥ 2, no "connection is not open" index error.
14. destruction-in-window (neighbour): the C3a (`beforeRename`, pass overtaken) and C3b (`afterClose`, held until the
    commit) scenes → destroyed word in no `library.sqlite*` file; plus the existing `destroyed-text*.test.ts` and
    `rebuild-interrupted.test.ts` unchanged and passing.
15. unlock-in-window: `beforeRename` unlocks the encrypted project → after the rebuild its text is searchable.
16. CLI path: `rebuildIndex` alone with a write at `beforeRename` → mark left (the CLI pass no longer leaves a wrong
    current index).

Faults to plant (each must turn at least one test red): keep `deleteMeta` at 392 (1, 3, 4, 6, 11); take `w0` after
`populate` (2); count only in `indexSource` (3, 4-review); count at the end of a write instead of the start, or ignore
`active` (5 or 1); take the clean check after an `await` / after `settle()` (14-C3b or 10); clear the mark at the end of
the loop unconditionally (7, 8); a stamp write that removes the mark (7); drop
the gate (5: index error); make the gate check and the db call two steps (5, flaky → assert deterministically with the
`afterClose` placement); copy rows from the old file into the new one (13: locked title appears).

## (e) Files, size, and notes on the reports

Files: `packages/library/src/index/db.ts` (IndexHandle ledger + gate, ~25), `index/sink.ts` (begin/end, gate, stamp
order, purge on closed, ~30), `index/rebuild.ts` (`w0`, carried mark, gate set/settle, clean check, final mark,
`afterSwap` seam, result flag, doc comments, ~30), optionally `worker-client.ts` (~10). Product ≈ 80–100 lines; tests ≈
450–600 lines (16 tests, most sharing one set-up). No schema migration (the mark is a `meta` row). No new words.

On the reports, from the code:
- Report 1's "dirty while `RUNNING_REBUILDS` has a pass" is too short a window: the entry is deleted in `finally` (473)
  before the loop's check (776); a stamp refresh in that gap still hides the loss. Any fix must hold until the check
  (B does it with the mark, not with a window).
- Neither report notes that `recordProjectStamp` writes after an `await` (106–107): a stamp write can itself hit the
  closed connection and be recorded as an index error.
- Neither notes that the worker client writes job rows straight into the index (worker-client.ts 1539–1612), outside
  the sink: the same window loses them, and no stamp sees job-journal appends. Not FR-893's acceptance; list it or
  fold it in (decision 4).
- Neither notes the CLI path (maintenance.ts 16), which calls `rebuildIndex` without the loop or a post-check.
- The `onProgress` callback is a ready seam inside the walk (621); report 2 asked for a lighter seam after the reopen
  — `afterSwap` above is that seam (`rebuildSeams.onSwapSettled` is synchronous and runs before the reopen's TEMP load).
- Report 2's "a write in another project corrects it" holds only because that project's refresh leaves P's walk-start
  stamp; under B this no longer matters.
- Both reports otherwise match the code as read.
