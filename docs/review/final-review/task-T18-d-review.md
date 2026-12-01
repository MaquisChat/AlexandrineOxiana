# Review — round 18, batch D (FR-771), `t18-d-zotero` 765e02b..44a1a8d

## Verdict: READY WITH FIXES

The mend itself is right: it uses FR-769's own stop (`Repo.lockStopOf`, the same registry, no second mechanism), cuts the request in flight, sends nothing afterwards for the batch's listings, files, storage redirect and a retry waiting in a timer, and leaves no other project stopped. Two gaps remain in the same two features (both older than this round, both in press points 1 and 2 of the dispatch).

## Important

**I1. A Zotero Web dry run (the import wizard's preview) keeps asking Zotero for a locked project, and is even served for one already locked.** `packages/library/src/import/bulk/run.ts:2797` (`adapter.scan(ac.signal, …)` in `dryRun`); route `apps/library-service/src/routes/import.ts:89`.
- Probe P2: an encrypted project, with the preview's item listing held. Lock → `request.signal.aborted` is **false**. After the release, **2 more requests** went to Zotero, and the route answered 200 with the full summary (33 items).
- Probe P5: the project was locked first, then the dry run was asked → **200, 3 requests to Zotero**, and a summary.
- The implementer named this as unchecked. It breaks the house rule for the import's own requests.
- Smallest fix: in `dryRun`, refuse a locked encrypted project at the start (as `preflight` does for a batch), and scan with `AbortSignal.any([ac.signal, repo.lockStopOf(projectId)])`. Add a test like test 2 that holds the dry-run listing.

**I2. In a sync of several links, one project's lock stops the other projects' syncs, and nothing says so.** `apps/library-service/src/routes/zotero-sync.ts:273` (`if (shown.outcome === "stopped" || …) break;`), together with `zotero-sync.ts` ending a batch cut by the lock as `stopped` / `project-locked`.
- Probe P3: links `user:42` → A (encrypted) and `group:7` → B. A's file download was held, then A was locked.
- History afterwards: only `[user:42, stopped, project-locked]`. B was **never run** in that "Sync now": 0 sources, no record.
- A lock during the key question ends `failed` instead, and the loop then goes on to B. So the same cause gives two different endings, and the other projects' fate depends on which request was in the air.
- Smallest fix: do not `break` the loop when the reason is `project-locked`; break only for a stop by the person or by a close. Add the two-link test.

## Minor (4)
1. `lock-during-zotero.test.ts:290`, the plain-project guard: the lock route's status is not asserted (`await call(...)` is discarded). The test proves only "the stop is not aborted for a plain project". A mutation that aborts every project's stop does fail test 3 (proved below).
2. The `lockStop.aborted` checks added in `accountCall` / `refusedFor` (`zotero-sync.ts:408,417`) are untested, and redundant for the tested path. Without them, `ProjectLockedError` reaches the outer catch → `failed/project-locked` anyway. The "unchanged since" question (:492) and the group key re-check (:405) carry the stop but have no test. They share the code path that test 6 covers.
3. One cause, two records: after a lock the batch shows "interrupted" with no note. If an unlock comes before the run's last save, the same batch shows "failed" with "The project was locked during the import; unlock it and resume the batch." (probe P4). Both are truthful.
4. The report's note on the accepted point: I agree with (a). The counts come from the journal, and the journal is written in the same transaction as the sources (`run.ts:1883,1958`), so they cannot be half-true. Nothing is written for a locked project. Option (b) would add a record change that the brief excludes.

## Checked and holding
- Every request kind of the import/sync batch goes through the one `ZoteroApi` signal (`zotero-web.ts:356–654`): listings, collections, tagColors, children, the file and its storage redirect, `extractArchive`, and the retry sleep (signal-aware, :366–381). P1: a 503 with Retry-After 20 s, then the lock → the run ended at once and 0 requests followed. With the `run.ts` stop removed, P1 timed out and the retry was sent.
- Scheduled / "Sync now" after the lock: the scheduler holds a locked link (`zotero-sync.ts` route :357), and the runner refuses at step 1 before any request.
- Race at the edge: a stored group's sources and journal lines are written in one transaction. An answer that lands after the lock is refused whole when stored. Lock twice and lock-then-instant-unlock (P4): 0 requests after the lock. The resume asks the rules again (`preflight`, `run.ts:2657`) and re-fetches only the listings and the one missing file.
- Memory: the scan generator (key inside `ZoteroApi`) ends with the run. `forgetSensitiveIfLocked` runs in the `finally` block, and the batch leaves `s.batches`. Progress events carry Zotero item keys, not titles. I found nothing identifying that stays reachable. This was checked by reading the code, not with a heap probe.

## Mutations
- `run.ts` `scanStop` → `this.abort.signal`: tests 1, 2 and 5 fail, and probe P1 times out. Restored.
- `zotero-sync.ts` `callStop` → `o.signal`: test 6 fails. Restored.
- `projects.ts` lock aborting every project's stop: test 3 (another project) fails. Restored.

## Runs (single files, nice 10)
lock-during-zotero 6/6; lock-during-lookups 8/8; `@ao/library` zotero-sync 77/77. Probes removed; `git status --short` is empty.

## Could not check
The real Zotero service and a real Mac. Memory was checked by reading, not by a heap snapshot.
