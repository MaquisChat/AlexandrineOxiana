# FR-893, the reverse loss (removals lost at a rebuild's swap): investigation report

## Answers

1. A project locked during a pass: CLOSED (shown by a run). The new file never holds a locked project's titles or text, and another pass is made anyway.
2. A source deleted (moved to the bin) during a pass: OPEN (shown by a run). Its row, title and text stay in the index after the swap, the index looks current, and nothing notices it afterwards. Even the next check (as at the next open) finds nothing wrong.
3. A destruction during a pass: CLOSED (shown by three runs). The R871/R880 rules hold, and the stamp-refresh trick does not break them.
4. Other removals the sink makes: OPEN wherever the sink rewrites a source. A title edit was shown by a run: the old title is still shown and found, the new one is not. A shortened text, a removed tag or collection membership and a resolved review item are open by reading. The project-level tag, collection and fieldwork tables are not written by the sink at all, so the fault does not reach them.

Tree: /home/user/AlexandrineOxiana/.claude/worktrees/kg-join, branch r30-trial, head 97d161d. It was clean before and is clean after. Logs: /tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29/FR893-1.log and FR893-2.log. The probe is kept as FR893-zz-fr893-probe.test.ts.txt in the same folder. Both runs had 11 tests, all passing. The tests only print what they observe; they do not assert the fault.

## How the probes place each moment

All probes go through `rebuildIndexIfNeeded(..., { force: true, rebuild: seams })` on a real repository whose sink is `createIndexSink(handle, { root, keyRing })`. This is the same setup as destroyed-text-overtaken.test.ts.

- The window (after the walk, before the swap): the `beforeRename` seam (rebuild.ts line 396). When a scene needs the live connection to be closed already, the `afterClose` seam (line 411) is used instead.
- "A sink write right after the swap": the `reloadProject` seam, which `reloadUnlocked` calls (line 429). It runs after `handle.reopen()` (line 424) and `settle()` (line 428), and before the post-pass check `stale()` (line 776). It is only called for an unlocked encrypted project, so every library in the probes has one (E2). In pass 1, the seam awaits a governed edit and then calls the real `indexUnlockedProject`.
- What a person sees: `search(handle.db, { projectId })` and `search(handle.db, { text })`. These are the exact calls the list route makes (apps/library-service/src/routes/sources.ts lines 187–195). It is the only route that reads the index (`search(` appears nowhere else in apps/library-service/src).

Baseline (A0, the known FR-893): a source created in the window, then an edit in the same project after the swap. Result: passes 1, the added source is not found, it is on disk, `isIndexStale` false, no mark. This matches the earlier report.

## Case 1: lock during a pass (CLOSED)

Why it cannot leak, by reading:
- R30 (db.ts lines 5–9 and 606–616): an encrypted project's titles, creators, text and annotations only ever go to the connection's in-memory TEMP schema. The persistent file holds only manifest-level rows (`manifestDetail`, lines 629–633: title "" and locked 1).
- During the walk, an unlocked encrypted project is indexed with `indexSource(..., { protected: true, withTemp: false })` (rebuild.ts line 604). So the new file gets manifest rows only, whatever the lock state.
- TEMP belongs to each connection. `handle.reopen()` (line 424) opens a new connection with an empty TEMP. `reloadUnlocked` (lines 484–507) loads only projects whose key is in the ring at that moment. `indexUnlockedProject` checks `still()` before every insert and purges if a lock arrived meanwhile (sink.ts lines 34–83).
- The lock itself (repo/projects.ts lines 656–678) only purges TEMP (`purgeProject`, db.ts lines 688–702) and wipes the key. It writes nothing persistent, so there is nothing persistent to lose.
- Another pass is made: an encrypted project's stamp depends on the lock state (`stampFor`, changes.ts lines 165–172: "changes" while its key is present, "manifest" mtime when locked). The pass's stamps were taken while it was unlocked. After the lock they differ, so `stale()` is true and pass 2 runs. A later write cannot hide this. A write in another project only refreshes that project's stamp (`recordProjectStamp`, sink.ts lines 98–108), and no write can be made in the locked project.

Runs (FR893-1.log lines 8, 11, 14; FR893-2.log line 14):
- Lock at `beforeRename`, then an edit in another project after the swap: passes 2. Searches for the locked project's title word and text word find nothing. The list holds one row with title "" and locked true. `isIndexStale` false. The projects row has locked 1.
- The same with the lock at `afterClose` (live connection closed): the same result. In addition, `repo.indexErrors` holds "project.lock: The database connection is not open", because the lock's purge hit the closed connection. This is harmless (the new connection's TEMP starts empty), but it is a recorded index error that a person could be shown.
- Lock with no write after the swap: passes 2, the same result. In the file, the source's persistent row is title "", locked 1, with no `source_text` row. The title word does appear in library.sqlite's bytes, both before the rebuild and after it. It is inside the folder name "Projects/Secret1/Sources/2026-11-10 Smith - Secret zzlocktitle [3zt7]" (pseudonymizeFileNames is false in the test's governance). That is the known R30 exception (index.test.ts says so) and has nothing to do with this fault. The text word is in no file.

What the routes do for a locked project: the list route does not filter by lock state at read time. It returns whatever `search()` gives (sources.ts lines 186–207) and only uses `locked` to skip availability and the needs-review flag. It relies on the index holding nothing for locked rows, which the points above guarantee.

## Case 2: deletion during a pass (OPEN, shown by a run)

Sequence:
1. The walk reads the project's Sources folder (rebuild.ts line 592) and, in that source's job, its record and text (lines 599–606). They go into the new file.
2. The source is deleted. `deleteSourceInTx` trashes the folder and queues `sink.removeSource(id)` (repo/sources.ts lines 895–907). The sink deletes the rows from `handle.db`, which is still the OLD file, and refreshes the project's stamp in the old file (sink.ts lines 168–172).
3. The swap renames the new file over the old one (rebuild.ts line 420). The removal is gone with the old file, and the new file still has the source.
4. A sink write in the SAME project after the reopen refreshes that project's stamp in the new file. `stale()` (line 776) is then false, and no further pass runs.

Runs (FR893-1.log lines 17, 20, 23):
- Following write in the same project: passes 1. The source is not on disk (`listSourceIds` does not include it). The search finds it by its text word and by its title word. It is in the list. Its words are in library.sqlite and library.sqlite-wal. `isIndexStale` false, no mark. The next `rebuildIndexIfNeeded` without force (as at the next open) does nothing (`nextCheckRebuilt` false). A later edit in the same project leaves the text searchable and the index current.
- Following write in another project: passes 2, corrected. The stamp of the deleting project in the new file stays old.
- No following write: passes 2, corrected.

What a person sees: in the project's source list, and in search by title or by full text, a source they deleted. It has its title and no availability (sources.ts lines 153–163: the record cannot be read, so nothing is shown). Opening it answers "not found" (`sourceOf`, sources.ts line 168). Searching for a word that was only in the deleted source's text still finds it. In this state the bytes of the deleted text also stay in library.sqlite. That matters for privacy, but a deletion (unlike a destruction) does not promise erasure.

The window: from the moment that source's job in the walk has read it, until the rename (line 420). A sink write in the same project must then land between the reopen (line 424) and the post-pass check (line 776). If the deletion falls in the moment the connection is closed (lines 410–424), `removeSource` throws on the closed connection. That is a recorded index error, and the row stays all the same (shown for the lock's purge, which does the same thing; by reading for `removeSource`). The window is about as narrow as the one for FR-893's added rows.

How long it lasts: for a plain project, with no end of its own. It survives restarts, because the stamps match, and later edits in the project do not touch the row. It ends only when a full rebuild runs for another reason: a manual rebuild, a needsRebuild mark (index missing or unreadable, a migration), or a stale check at some open that fails for any project. That could be a change written outside the app, or, by reading only, an encrypted project that was unlocked when stamps were last written and is locked at the next open (its stamp mode then differs, changes.ts lines 165–172; not run). Restoring the source would correct its own row. For an encrypted project, the deleted source's title and text live only in TEMP. They go at the next lock, and an unlock reloads from the files (`indexUnlockedProject` purges first), so only the manifest row without a title would stay.

One more path, by reading: a sink write whose project the index cannot find falls back to `recordStamps` (sink.ts lines 152–156: `info("")` has no rel or data), which refreshes the stamps of ALL projects. For example, `removeSource` for a source whose row was itself lost by FR-893 has `row` undefined (sink.ts line 169). Such a write after a swap hides every project's loss, not only one.

## Case 3: destruction during a pass (CLOSED, shown by runs)

What the rules guarantee (rebuild.ts lines 62–150, 367, 396–407; repo/destroy.ts lines 158–170, 202–209, 238):
- Every pass is registered in `RUNNING_REBUILDS` before it reads anything (line 367).
- At the destruction's commit, `markRebuildsOvertaken` marks and aborts every pass of the library that has not claimed its swap. Such a pass never swaps: the check at line 402 and the claim at line 407 are one synchronous step. Its file is shredded and it returns `overtaken`. The live index then gets the destruction's re-index, which carries an explicit text (R863 3). It keeps the "stale"/"forced" mark that `rebuildIndexIfNeeded` set (line 768), so `stale()` is true whatever the stamps say (line 644), and another pass runs.
- A pass that has already claimed its swap is not marked. The destruction's first index hook waits for `rebuildSwapsSettled` (destroy.ts line 169), so its re-index and log checkpoint go into the NEW file after `settle()` (line 428).
- So the destruction's removal is never written into a file that is then thrown away. The stamp-refresh trick cannot hide anything: in the overtaken case the mark wins, and in the swapping case the re-index lands in the new file.

Runs (FR893-1.log lines 26, 29, 32):
- C3a, destruction at `beforeRename` (pass 1 overtaken), then an edit in the same project after pass 2's swap: passes 2. The destroyed word is not found and is in no library.sqlite* file. Not stale, no index errors.
- C3b, destruction committing while the swap is claimed (`afterClose`, held until the commit), then an edit in the same project after the swap: passes 1. The word is not found and is in no file.
- C3c, destruction started at `afterClose` without waiting, and the same-project edit after the swap: the edit waits behind the destruction in the write queue. Passes 1, the word is gone, no index errors.

What is not covered by these rules: they protect only the destruction's own change. A deletion (case 2) or an edit (case 4) has no such hook (`markRebuildsOvertaken` and `rebuildSwapsSettled` are called only in destroy.ts).

## Case 4: other removals and shortenings (by reading, plus one run)

- A title or other field edited (shown by a run, FR893-1.log line 35, C4): the title was changed in the window, then an edit in the same project after the swap. Passes 1. The search finds the OLD title and shows it in the list. The new title is not found, and the index is current. The cause is the same as case 2: `editSource`/`updateSource` call `sink.indexSource`, which writes into the old file.
- A text replaced by a shorter one, or a text file removed: the same loss. `indexSource` writes the new text into the old file (db.ts lines 515–523), the new file keeps the text read at the walk, and words that are no longer in the source stay searchable.
- A tag or collection removed from a source: the same loss. Membership is rewritten by `replaceMembership` inside `indexSource` (db.ts lines 635–648), so filtering by that tag or collection still lists the source.
- A tag, collection or fieldwork entity deleted from a project: not affected by this fault. The sink never writes the project-level tables of a plain project (`indexProjectEntities` is called only by the walk, rebuild.ts line 589, and for TEMP in sink.ts line 37), and nothing reads them except through per-source membership.
- A review item resolved: the same loss. `writeReviewLine` queues `sink.indexReviewItem` (repo/review.ts line 496), an upsert into the old file. The new file takes review rows from `review/pending.jsonl` as read at the walk, and these win over rows carried from the old file (rebuild.ts lines 372, 623–630). So the item stays "pending" in the index, and the list keeps its "needs review" mark (`waitingForReview`, sources.ts lines 126–131). `indexReviewItem` writes no stamp, but the resolving change's other sink writes do.

## What a fix of FR-893 must also cover

- The fix must cover every sink write, not only inserts: `removeSource`, `indexSource` used as a rewrite (text, title, membership) and `indexReviewItem`. The two sturdy options in the earlier report already do this, because the extra pass walks the files again. Those options are: hold stamps for the whole pass, or a "dirty during a pass" flag that forces another pass, with the mark left in place if the last pass is still dirty. A "replay into the new file" fix would have to replay removals and rewrites as well, in order.
- The fix must cover sink writes made while the connection is closed (rebuild.ts lines 410–424). They throw "The database connection is not open" and are lost outright (seen for the lock's purge). Either they wait for the swap, as the destruction does with `rebuildSwapsSettled`, or they count as dirty.
- The fix must cover the fallback `recordStamps` (sink.ts line 155), which refreshes every project's stamp at once.
- `MAX_PASSES` (rebuild.ts line 740): if the last pass is still dirty, leave the needsRebuild mark rather than return as current.

Tests that would pin the open cases (packages/library/src/index, no timing):
- Deletion: a plain project with sources A and B, B with its own text word, and an unlocked encrypted project so that `reloadProject` runs. `rebuildIndexIfNeeded({ force: true, rebuild: { beforeRename: delete B, reloadProject: edit A, then call the real indexUnlockedProject } })`. Expect: a search for B's word gives 0, the list matches `listSourceIds`, or at least `isIndexStale` is true. Today: B is found, the index is current, and the next check does nothing.
- Edit: the same, with B's title changed in `beforeRename`. Expect the new title found and the old one not.
- Review resolution and tag removal: the same shape, checking `review_items.status` and a tag-filtered list.
- A lighter seam just after `handle.reopen()` would avoid needing an encrypted project. One option is an awaited `rebuildSeams.onSwapSettled`; today it is synchronous.
- Case 1 and case 3 tests would guard against regressions: the C1 and C3 scenes above, expecting what they show today.

## What I could not find out

- How often the window is met in real use. Only forced placements were run; nothing was timed.
- Whether a library with an encrypted project that was unlocked at the last stamp write really rebuilds in full at its next open. If it does, that would end a case-2 or case-4 state at the next open in such libraries. I only read this; I did not run it.
- I did not run the service routes themselves. I used the `search()` calls the list route makes, verbatim.
- The shortened-text, tag-removal and review-resolution scenes were not run (by reading only, as the brief allowed). The closed-connection path for `removeSource` was not run either (only the lock's purge was).
- I did not look at Windows, where `openToOverwrite` is skipped.

## Housekeeping

No product file was edited. The probe file packages/library/src/index/zz-fr893-probe.test.ts was created, run twice, copied to the scratch folder and removed by its exact name. `git status --short` is empty, and HEAD is 97d161d. No vitest process is left. The probes' temporary folders (ao-fr893-*) were removed by the kit's close; none is left under /tmp.
