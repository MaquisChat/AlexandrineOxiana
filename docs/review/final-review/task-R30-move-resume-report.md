# R30 trial join: "batches being resumed are in the work registry" (5 of 20) — investigation report

## Answer

(b) A fault of the product that is older than the trial join. The test is right to expect 20; the join did not bring the fault in.

How sure: high. The same loss was made to happen on demand, with the same assertion failing, on both the trial tree (97d161d) and the base (f71f98b), by only slowing two steps of the product (no change of logic). The code involved (packages/library/src/index/rebuild.ts, packages/library/src/index/sink.ts, the bulk import run, the move route) is not touched by the join: `git diff --stat f71f98b 97d161d` lists none of those files, and the join's +32 lines in state.ts are the new `lockSettled` and `LOCK_SETTLE_BOUND_MS`, which this test never reaches. The test also failed once, unmodified, as `nobody` on the trial tree ("expected 4 to be 20"). It did not fail unmodified on the base in 80 runs, but at a rate near 1 in 80 that proves nothing either way; the forced reproduction on the base is what settles that the fault is there too.

What the fault is: the 20 sources are all on disk and the batch is rightly "finished"; it is the library's search index (which the source list reads) that silently loses the rows written while an index rebuild was swapping files, and then looks current, so nothing rebuilds it again until some later open or a manual rebuild.

## The mechanism, step by step

1. After the move, the library is opened at its new place. `openLibrary` (apps/library-service/src/state.ts, about lines 1099–1105) calls `activate(s)` first, which resumes the batches paused for the move (`resumeBatches`, about line 1403), and then `startIndexRebuild(s, needsRebuild, { atOpen: true })`. So the resumed batch and the index check run at the same time.
2. In every run I logged, the index of the moved copy is found stale at that open (`rebuildIndexIfNeeded`, packages/library/src/index/rebuild.ts line 764: `force=false`, then a pass starts), so a full rebuild pass runs while the batch imports.
3. A pass (`rebuildOnce`, rebuild.ts lines 336–478) computes the stamps, walks the project folders (`populate`, lines 517–635) into a new file, then closes the live handle, renames the new file over `library.sqlite` and reopens the handle (lines 407–428).
4. Meanwhile the batch stores its items in one group (GROUP = 32, run.ts line 769; here the remaining 16 items are stored together at the end of the scan) and, after that commit, the index sink writes one row per source (`createIndexSink().indexSource`, sink.ts lines 158–167) into `handle.db`, which is still the OLD file until the swap. Every row written after the walk read the Sources folder and before the swap goes into the old file and is lost when the new file is put in its place.
5. Each sink write also refreshes the project's stamp (`stamp()` → `recordProjectStamp`, sink.ts lines 98–108 and 152–156). The first sink write that lands AFTER the swap writes the current stamp into the NEW file. The pass then asks `stale()` (rebuild.ts line 776 → `isIndexStale`, lines 643–649), which reads that fresh stamp, finds the index "current", and stops. Nothing is left marked; the rows written in step 4 are simply missing.
6. The batch's own record is correct ("finished", 20 created), the 20 source folders exist, and `GET /projects/:id/sources` answers from the index (apps/library-service/src/routes/sources.ts lines 186–207), so it says 4 + (rows written after the swap). "5 of 20" is 4 sources from before the move (seen by the walk) plus the last one of the 16, written just after the swap; the other 15 went into the replaced file.

If no sink write lands between the swap and the `stale()` check, the check sees the old stamp, finds the index stale and makes another pass, which recovers everything (seen in one probe run: pass 0 lost rows, pass 1 indexed 20). So the loss needs the swap to land inside the burst of sink writes, with a write following it before the check: a narrow window, which is why the test fails rarely. Note also that `MAX_PASSES = 3` (rebuild.ts line 740): a library that keeps changing through three passes ends with the same kind of loss even without the stamp refresh.

## Evidence

Logged run, unmodified timing (trial tree, MOVE-27.log): the walk of pass 0 at the new place indexed 4, swapped, `staleAfter=false`, and only then did the batch store its 16 items; final files=20, index=20 (the race did not happen).

Forced runs: a temporary probe made each of the first N sink writes wait 20 ms and made the rebuild wait, before its swap, until N sink writes had started; nothing else changed.
- Trial tree, N=12 (MOVE-29.log): rebuild pass 0 `indexed=4`, sink writes #5–#12 before the swap, `swapped`, #13 and #14 after it, then `rebuild-pass 0 end staleAfter=false`; the batch "finished"; files=20, index=13. The test failed with "AssertionError: expected 13 to be 20" on line 2638, the same line as the reported failure.
- Trial tree, N=19 (MOVE-30.log): `staleAfter=false`, files=20, index=6: "expected 6 to be 20".
- Base, N=12 (MOVE-32.log): the same sequence; files=20, index=13: "expected 13 to be 20".
- Trial tree, an earlier probe where the writes after the swap were also slowed (MOVE-28.log): `staleAfter=true`, pass 1 indexed 20, the test passed. This shows that the write after the swap, refreshing the stamp, is what hides the loss.

The natural failure (MOVE-104.log, trial tree, as nobody, nothing changed): "AssertionError: expected 4 to be 20" at line 2638, after the batch-state line passed. Same shape: no row of the resumed batch survived.

## Counts of runs (only that one test, nothing changed in the tree)

| Tree | User | Runs | Passes | Failures |
|---|---|---|---|---|
| trial, 97d161d | root | 40 | 40 | 0 |
| trial, 97d161d | nobody | 40 | 39 | 1 ("expected 4 to be 20") |
| base, f71f98b | root | 40 | 40 | 0 |
| base, f71f98b | nobody | 40 | 40 | 0 |

Logs: /tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29/MOVE-1.log to MOVE-26.log and MOVE-41.log to MOVE-54.log (trial, root), MOVE-101.log to MOVE-140.log (trial, nobody), MOVE-201.log to MOVE-240.log (base, nobody), MOVE-301.log to MOVE-340.log (base, root). Logged and probed runs (not counted above): MOVE-27.log to MOVE-32.log. The probe as a diff: MOVE-probe.patch in the same folder.

The nobody runs used the same way as scripts/test-nonroot.mjs: `setpriv --reuid=65534 --regid=65534 --clear-groups --`, node with the worktree's node_modules/vitest/vitest.mjs, `--configLoader runner`, HOME set to a fresh folder under /tmp owned by nobody (removed after each loop), NODE_ENV=test, nothing in the repository changed.

## What I changed temporarily, and that it is put back

In both worktrees: logging lines (to stderr) in apps/library-service/src/server.test.ts, packages/library/src/import/bulk/run.ts, packages/library/src/index/rebuild.ts and packages/library/src/index/sink.ts, and the probe (active only with the environment variable MOVE_PROBE) in rebuild.ts and sink.ts. All four files were put back with `git -C <worktree> checkout -- <file>`; afterwards `status --short` is empty in both and the heads are 97d161d and f71f98b. No counted run had any of these changes.

## What a fix must do, and the test that would pin it

The index must not be taken for current after a pass that missed writes. Any one of these closes it; the first two together are the sturdy form:
- While a rebuild pass is running (from its walk to its post-pass check), the sink must not refresh stamps (extend the existing `holdStamps` idea, sink.ts lines 125–130, to cover the whole pass, not only the check at open), so a write made during the pass always leaves the index stale and causes another pass.
- Or the sink must note that it wrote during a pass (a "dirty" flag set by every sink write while `RUNNING_REBUILDS` has a pass for that root) and `rebuildIndexIfNeeded` must make another pass when it is set; and if the last allowed pass is still dirty, leave the "needs rebuild" mark on the index rather than return as if done, so the next open rebuilds.
- Or the writes the sink made into the old file during the pass are replayed into the new one after the swap.

A test in packages/library (index rebuild), not depending on timing: run `rebuildIndexIfNeeded` with the existing pass seam `rebuild.beforeRename`; in that seam, create a source through the repository (its sink row goes into the old file); in `afterClose` or right after the swap, create a second source (its sink write refreshes the stamp). Expect, after the rebuild resolves, both sources in the index (`search` total equals the number of source folders), or at least `isIndexStale` true. Today it would end with the first source missing and the index "current". A service-level test like the one that failed would also pin it once the timing is forced the same way.

## What I could not find out

- Why the moved copy's index is stale at its first open in every logged run (so that a full pass runs at all). It may be a change written into the library after the move's checkpoint of the index; I did not trace it. If the moved copy were not stale, this test would not meet the race, but the fault in rebuild and sink would remain for any other rebuild that runs while something writes.
- Why the natural failure showed up only as nobody (1 in 40 there, 0 in 40 as root, 0 in 80 on the base). With rates this low, the counts cannot tell the trees apart; the forced reproduction on both is the evidence. A run with CPU load beside it, to raise the rate, could not be made: the command that started the busy loops was refused by a permission check (it ran `sh -c` together with a folder removal), and as the rules require I did not try it again in another form.
- The reported failure ran in the worktree agent-a43a7756acd4b0b1a (named in the output), not in kg-join. I took that to be the same tree as kg-join at 97d161d, as the brief says; I did not touch or check it.
