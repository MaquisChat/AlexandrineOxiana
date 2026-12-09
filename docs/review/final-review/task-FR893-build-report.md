# FR-893 builder report

**Builder stopped at the coordinator's direction after a second destruction-order regression.** The independent review candidate is e7ab79bb. The proposed timeout handoff in the builder worktree is uncommitted and unverified. It differs from that candidate only in index/rebuild.ts and repo/destroy.ts. No existing test was edited. The final matrix is incomplete.

Branch `work-fr-893-index-swap`, based on `6f7b3a6d428404d3fd4fd771386df19d28192e68`. The coordinator recorded the review candidate at e7ab79bbe1e46b21793aef9aa50b20fd24b94ed9. The builder neither committed nor pushed. Only the two-file, unverified G4 follow-up remains uncommitted. The unfinished historical change was not imported. File references below are under `packages/library/src` unless otherwise stated. Logs are under `/workspace/scratch`.

## Rulings

| Ruling | Implementation and verification |
|---|---|
| D1 | `index/rebuild.ts:365,416,454` snapshots at pass entry, puts the marked replacement in place, checks synchronously on reopen. A pass also stays dirty if a write was already active at entry and completed before the swap. A clean pass removes the mark. |
| D2 | `index/db.ts:57–95`, `index/rebuild.ts:379,432,508`. One counter increases per sink call and one tracks outstanding calls. Gate admission and synchronous database work share a turn. The same swap promise serves the sink and destruction. Cleanup releases the gate after recovery on failure as well as after a successful swap. The abort after claim and failed rename tests assert a waiting write has settled after the rebuild ends and one event-loop turn. |
| D3 | `index/sink.ts:167–242`. Six methods count through finally. The lock's purge and checkpoint are unchanged. The unlock helper loads source files and journals across awaits using one db object, including `job-journal.ts:581,678`. Its complete operation holds a lease on that connection. A claimed swap admits no new loader and waits for an admitted loader to finish before closing. The loader itself calls neither a gated sink nor the swap. A normal encrypted source write checks the current key at its last database step, preserving only manifest-level data after a lock. |
| D4 | Audit below. No early sink caller. No precommit call-site change. The separate approved repo/destroy.ts ordering extension is described under D15. |
| D5 | Uses existing meta row and value `stale`. No new screen words or schema. |
| D6 | `index/rebuild.ts:789,821–831`. Three passes maximum. The stale check after the third pass supplies the final mark even if the completed pass cleared it and staleness came from the stamps. No timer or additional rebuild. |
| D7 | `index/sink.ts:98–116,159–165`. Single-project stamp read precedes synchronous read/merge/write on the admitted connection. With no prior stamp map the full computation happens first, then merges with a map installed meanwhile. Unknown projects still refresh every project. Stamps never alter the rebuild mark. |
| D8 | `index/rebuild.ts:22,45,348,454–461`. Each result carries a non-enumerable dirty boolean, including discarded passes. Two existing exact-object assertions found that initially adding an enumerable field changed the existing report shape. Both passed with the non-enumerable field in FR893b-result-shape.log. Awaited afterSwap is after gate settlement and before unlocked reload. |
| D9 | No worker-client changes. Direct writes outside the sink remain FR-896. |
| D10 | Service stamp hold and CLI unchanged. Tests call the single-pass API used by the CLI. |
| D11 | `index/rebuild-concurrent-writes.test.ts`. Cases cover additions, binning, shorter text, changed title, tag, collection, review, interrupted and failed swaps, pass limit, known and unknown stamp refreshes, clean and dirty CLI passes, all six sink methods, encrypted lock and unlock, and destruction at both seams. The lock test expects the existing index error at afterClose under D3. No existing test line changed or removed. |
| D12 | See mutation table. Each mutant was planted separately and restored from the uncommitted builder original in finally. Git status checked after each restoration. Branch checkout would have discarded the uncommitted implementation, so exact file content was restored instead. |
| D13 | Crash table below. These are on-disk protocol guarantees inferred from the code where a crash point has no probe. |
| D14 | New comments refer to the code's own gate, key check and loader behavior. No new platform claim. |
| D15 | Coordinator authorized one extension, repo/destroy.ts:138,167,237. On its own, the initial D15 implementation caused three unchanged destroyed-text-overtaken assertions to fail by overlapping the next walk with the committed destruction’s index hooks. The commit now gives only passes it overtook the settlement promise of its mutation; finally settles it on success or failure. After the discarded pass releases its files and signals its end, its caller waits for those specific hooks before beginning a retry. Closing aborts that wait, and the third pass has no retry to wait for. No global queue barrier or sink exemption. The unchanged overtaken file then passed all 10 cases. Other files are db.ts, rebuild.ts, sink.ts and the new test. No existing test edits. No staging, commit or push as instructed by coordinator. The builder report and logs live in scratch outside the worktree. |

## Every caller of a counted method

Every transaction hook below is registered when a mutation is being assembled. The actual call is `repo/mutate.ts:611–613`, after disk writes, committed marker, anchor and cleanup (`mutate.ts:595–610`).

| Caller in repo/ | Sink method | Order |
|---|---|---|
| sources.ts:687,840,880,980 | indexSource | Source creation, edit or rewrite has committed to disk before the registered hook runs. |
| sources.ts:907 | removeSource | Source has been removed from its live folder before the hook runs. |
| destroy.ts:204 | indexSource | Destroy transaction has committed. Its registered hook reads surviving text before calling the sink. Existing wait for discard/swap and file overwrites is retained; the commit also supplies its own mutation settlement for a retry. |
| assets.ts:170,392 | indexSource | Asset and source-file changes are committed before indexing. |
| annotations.ts:146 | indexSource | Annotation and source-file writes are committed first. |
| import-ops.ts:100 | indexSource | Imported source change is committed before invoking the hook. |
| review.ts:496 | indexReviewItem | Review journal write is committed before the hook runs. |
| projects.ts:198 | indexProject | Staged project renamed into place at line 191 and anchor updated first. |
| projects.ts:319 | projectUnlocked | The unlock key is already in the ring. Writable unlocks await their audit in finishUnlock and check for a superseding lock before invoking the sink. Read-only unlock has no disk mutation. |
| restore.ts:875,881 | indexProject | Staging renamed into place, project reloaded and anchor updated before both branches. |
| restore.ts:876 | indexSource | Same restore publication, then each source file read before its sink call. |
| restore.ts:880 | indexLockedProject | Same restore publication, then committed manifest rows passed to sink. |

No direct caller in production apps/. The rebuild's private replacement writer, stamp writes and the existing unlock job loader were examined separately. Direct worker-client job writes remain outside the approved change.

## Red tests

`FR893b-red.log` first exposed the missing final mark alone. Four scenarios initially passed because the baseline lacked afterSwap and never performed the post-swap write. A real unlocked project and the existing reload seam placed that write in the same window on the baseline. `FR893b-red2.log` then failed all five tests by assertion before any product edit. In order: added row missing, binned row still found, title scenario made only one pass, all-project refresh hid added row, third pass had no mark. The final title case uses a distinct refreshed source so the post-swap edit itself cannot repair the changed title. Green runs and the mutation probes check actual rows, text and marks.

## Crash table

| Process dies after | Live file if the process dies there | Probe |
|---|---|---|
| Before entry mark or direct single-pass walk | Previous live file and its previous mark state. Direct rebuildIndex has no separate old-file entry mark. | Direct CLI single-pass tests. |
| Loop entry mark, before or during walk | Old live file marked with its previous reason, forced or stale. Before tmp creation there is no new file. Once created, the private file is marked rebuilding. | Existing rebuild-interrupted tests. |
| Private walk done, before private mark becomes stale | Old live file as above. Private file is still rebuilding. | beforeComplete interruption neighbor. |
| Private file marked stale, logged changes checkpointed and connection closed | Old live file as above. Completed private file is marked stale. | Read-only open of the replacement in beforeRename. |
| Swap claim, loader drain, checkpoint, old handle close and side-file cleanup | Same old file and mark. Unpublished replacement remains marked stale. | Lease and abort/rename tests. |
| Abort or failed rename before publication | Old file, previous mark. On a handled failure the tmp file is shredded and old connection reopened. | Abort-before-claim, after-claim abort, simulated rename failure; old-file witness. |
| Rename completed, before reopen/check | New live file marked stale. A crash after rename cannot expose an unmarked incomplete replacement. | Pre-rename inspection of that exact private file. No process kill between rename and reopen. |
| Reopen and dirty decision | Dirty new file marked stale. | Six CLI single-pass cases, active write, closed-window edit. |
| Reopen and clean decision | New file unmarked after the synchronous delete commits. Until then it is marked stale. | Clean and microtask-at-reopen tests. |
| Old-file overwrite, settlement and unlocked reload | Clean new file unmarked, dirty new file stale. Unlocked contents are connection-local and reloaded when needed. Old file overwrites and hold/release ordering follow R868/R871/R880. | Two destruction windows, lock windows and encrypted gated source. |
| Between passes, final stale check, loop return | Dirty replacement stays marked. A subsequent clean pass clears it. A stamp-only stale last pass gains stale at the final mark; a crash in the interval after the stamp check and before setting the mark leaves the existing stamp mismatch for next open. Three dirty passes leave stale for the next open or manual rebuild. | Pass limit and stamp-only final-mark tests. |

## Existing user-facing text

In the Library source list, `packages/ui/src/components/SourceTable.tsx:71–79` shows “The search index is being rebuilt: annotations become searchable when it finishes.” while rebuilding. If still marked after the last pass it shows “Annotations are not searchable yet: this library's search index needs rebuilding. To rebuild it now, close the library here and run the command-line tool's rebuild-index command on it; other searches work meanwhile.” These are existing strings. Search sets incomplete for stale in `index/search.ts:162–164`.

## G4 handoff

The existing case “the G4 window: the pass reaches its check after the destruction's re-index wrote; search never finds the word once the destruction returned” in index/destroyed-text-files.test.ts:338–390 exposed the second regression on e7ab79bb. Its beforeRename seam holds the first pass while an already committed destruction waits for that pass to discard. R880’s existing bound expires, the real index write completes, and the wrapper deliberately holds the destruction’s hook until the next walk reaches beforeComplete. The new barrier waited for this hook to end before starting the next walk. Each side therefore waited for the other. The unmodified neighbor timed out at its own 30-second test and teardown bounds; this is a failure, not an assertion-based pass. The same G4 test and teardown timed out on the required repeat. In both runs the other 13 tests passed. These runs loaded the review candidate before the unverified follow-up was written.

From packages/library the command was `ORT_DISABLE_TELEMETRY=1 nice -n 10 pnpm exec vitest run src/index/destroyed-text-files.test.ts`, with Node 22.23.5 and pnpm 10.28.0 on PATH. See FR893b-neighbor-30.log and FR893b-neighbor-30-retry.log. No runner timeout flag was used.

The uncommitted follow-up makes rebuildDiscardsSettled return whether the discard finished before its existing bound. The destruction permits a retry when that bound expires, or in runMutation.finally on the normal path. Subsequent writes still use the same counter and gate. It adds no timer. The independent reviewer is evaluating e7ab79bb, which does not include this proposal. The modified G4 scenario has not been rerun in this worktree after the coordinator ordered a pause.

## Additional ordering evidence

The first exact-object comparisons and the destruction neighbor failed by assertions before their corrections. Four separate mutations remove the destruction-specific retry wait, move it before the discarded-pass signal, omit close cancellation, or settle the committed destruction only on successful return. Their cases assert the ordering or observed promise settlement, with no test timeout. A close can finish while the test still holds the destruction. The ordering case records the actual discarded-pass signal before observing each of two independent destruction promises.

## Verification at stop

On the committed review candidate the new suite passed 41/41 five times (205 passing test cases across the five runs). The two required G4 runs both failed only by test and teardown timeouts on that candidate. The specific three earlier overtaken failures had all been corrected on the candidate, and its unchanged ten-case overtaken suite passed. The earlier library typecheck passed before the destruction-specific extension. The remaining library neighbor runs, three service repetitions, and final three typechecks were not completed before the coordinator stopped this round. The final-run table below identifies the actual runs; ten early neighbors are on an earlier version. Most recent untouched neighbors in the last index batch after the G4 repeat ran with the uncommitted proposal present.

## Boundaries

A separate unchanged index.test.ts backup fixture fails with PolicyDeniedError on this cloud workspace because /tmp and /workspace are overlay, excluded from storage discovery. The coordinator independently reproduced the same failure on the unmodified 6f7b3a6 baseline. See /workspace/scratch/ao-fr893-baseline-backup.log. No storage policy, mount or test fixture was modified.

FR-896 (direct job-row writers), FR-897 (external changes hidden by a later stamp refresh) and FR-898 (mark left for next open or manual repair after the last allowed pass) remain as ruled. The service explicitly refuses simultaneous rebuilds of one session at apps/library-service/src/state.ts:1122. The gate and write ledger belong to one handle. The existing lock's closed-connection index error is intentionally preserved. Crash outcomes are based on marked files at the observed seams and the ordering in the code; they do not include live power-cut tests.

## Mutation outcomes

Each log below contains the runner result. Failed mutants below were caught by assertions, not by a runner deadline.

| Fault (log suffix) | Outcome | First case that failed |
|---|---|---|
| unchanged-mark | assertion | marks the completed replacement before the rename and keeps the old marked file on failure |
| late-snapshot | uncaught | Survived the initial mid-walk fixture. Follow-up above adds a completed sink call inside the walk. |
| ignore-active | assertion | a sink write begun before the walk and finished before rename dirties the pass |
| late-begin | assertion | counts the write before its first database step and releases it when the step throws |
| late-clean-check | assertion | checks cleanliness in the same turn as reopening |
| after-settle-check | assertion | checks cleanliness in the same turn as reopening |
| clear-loop | assertion | leaves the third dirty pass marked until the next clean rebuild |
| stamp-clears | assertion | leaves the third dirty pass marked until the next clean rebuild |
| no-gate | assertion | releases a waiting write after rename fails |
| split-gate | assertion | a synchronous database step runs in the turn that admits it |
| copy-rows | assertion | an encrypted write at close is searchable once, and a lock clears its private words |
| no-settle-rename | assertion | releases a waiting write after rename fails |
| no-settle-abort | assertion | releases a waiting write after abort fails |
| end-outside-finally | assertion | counts the write before its first database step and releases it when the step throws |
| no-final-mark | assertion | marks a last pass whose stamp is stale even when no counted write dirtied it |
| no-lease | assertion | the swap waits for an admitted unlock loader before closing its connection |
| uncounted-indexSource | assertion | indexSource makes a single CLI pass dirty |
| uncounted-removeSource | assertion | removeSource makes a single CLI pass dirty |
| uncounted-indexProject | assertion | indexProject makes a single CLI pass dirty |
| uncounted-indexLockedProject | assertion | indexLockedProject makes a single CLI pass dirty |
| uncounted-indexReviewItem | assertion | indexReviewItem makes a single CLI pass dirty |
| uncounted-projectUnlocked | assertion | projectUnlocked makes a single CLI pass dirty |
| late-snapshot-again | assertion | remembers a counted database step completed inside the walk |
| skip-lock-check | assertion | does not put private text back after a lock during an admitted source read |
| read-stamps-before-computing | assertion | merges a project's stamp with another project's refresh that finished during its file read |
| copy-rows-again | assertion | an encrypted write at close is searchable once, and a lock clears its private words |
| count-only-source | assertion | removeSource makes a single CLI pass dirty |
| after-settle-sync | assertion | checks cleanliness before synchronous work at gate settlement |
| skip-lock-option | assertion | does not put private text back after a lock during an admitted source read |
| begin-at-end | assertion | counts the write before its first database step and releases it when the step throws |
| no-specific-wait | assertion | a retry waits for each overtaking destruction only after signalling that the pass was discarded |
| wait-before-discard-end | assertion | a retry waits for each overtaking destruction only after signalling that the pass was discarded |
| no-close-during-wait | assertion | a close stops the retry while the specific destruction's re-index is still held |
| destruction-no-finally | assertion | a failed committed destruction settles its notification to the discarded pass |

Mutation logs are named FR893b-mut-<suffix>.log. The original late-snapshot test let the disk transaction reach the sink after the walk. The additional in-walk call in the new test file completes before the snapshot in the mutant and catches that specific fault.

## Final verification

| Log | Test file or typecheck | Exit | Result |
|---|---|---|---|
| FR893b-neighbor-1.log | src/capture/download-run.test.ts | 0 | 37 passed (37) |
| FR893b-neighbor-2.log | src/capture/fr837-capture-copies.test.ts | 0 | 4 passed (4) |
| FR893b-neighbor-3.log | src/capture/fr848-raw-output.test.ts | 0 | 21 passed (21) |
| FR893b-neighbor-4.log | src/capture/link-capture.test.ts | 0 | 71 passed, 1 skipped (72) |
| FR893b-neighbor-5.log | src/capture/profile-capture.test.ts | 0 | 69 passed (69) |
| FR893b-neighbor-6.log | src/find/runner.linked-missing.test.ts | 0 | 62 passed (62) |
| FR893b-neighbor-7.log | src/find/runner.test.ts | 0 | 350 passed (350) |
| FR893b-neighbor-8.log | src/import/bulk/bulk-abandon.test.ts | 0 | 50 passed (50) |
| FR893b-neighbor-9.log | src/import/bulk/bulk-asked-to-wait.test.ts | 0 | 1 passed (1) |
| FR893b-neighbor-10.log | src/import/bulk/bulk-closing.test.ts | 0 | 2 passed (2) |
| FR893b-neighbor-30.log | src/index/destroyed-text-files.test.ts | 1 | 1 failed, 13 passed (14) |
| FR893b-neighbor-30-retry.log | src/index/destroyed-text-files.test.ts | 1 | 1 failed, 13 passed (14) |
| FR893b-neighbor-31.log | src/index/destroyed-text-overtaken.test.ts | 0 | 10 passed (10) |
| FR893b-neighbor-32.log | src/index/destroyed-text.test.ts | 0 | 26 passed (26) |
| FR893b-neighbor-33.log | src/index/fr833-index-log.test.ts | 0 | 32 passed (32) |
| FR893b-neighbor-34.log | src/index/index.test.ts | 1 | 1 failed, 59 passed (60) |
| FR893b-neighbor-35.log | src/index/rebuild-interrupted.test.ts | 0 | 13 passed (13) |
| FR893b-new-1.log | src/index/rebuild-concurrent-writes.test.ts | 0 | 41 passed (41) |
| FR893b-new-2.log | src/index/rebuild-concurrent-writes.test.ts | 0 | 41 passed (41) |
| FR893b-new-3.log | src/index/rebuild-concurrent-writes.test.ts | 0 | 41 passed (41) |
| FR893b-new-4.log | src/index/rebuild-concurrent-writes.test.ts | 0 | 41 passed (41) |
| FR893b-new-5.log | src/index/rebuild-concurrent-writes.test.ts | 0 | 41 passed (41) |

All runs foreground and serial at nice 10 with ORT_DISABLE_TELEMETRY=1. No command-line timeout flags were passed to Vitest. The external process bound was below 10 minutes per run. The service normally uses a null or fake worker in this suite.
