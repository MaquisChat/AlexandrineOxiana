# FR-849 — adversarial review

Reviewed: worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-833`, branch `fr-849-bulk-copies`, head 7d11494, base 85f70f9. Logs are in `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/b27/` (files `FR849-rev-*.log`). At the end `git status --short` is empty and the head is still 7d11494. Nothing was committed.

**Verdict: READY WITH FIXES**

The four new call sites do what the design and Ruling R918 ask, and no sequence I tried removes or overwrites a person's file, removes a file still being read, or touches a governed change. But the one-line filter added to FR-837's `dropStored` (R918 5) turns FR-837's own removal into a no-op in a library reached through a symbolic link (finding I1, proven by a probe). Two guards have no test (I2, I3), and the report's claim about T13 is wrong.

## Findings

### I1 — Important — In a library reached through a symbolic link, FR-837's own removal site no longer removes anything
- **What is wrong.** `dropStored` (`packages/library/src/import/bulk/run.ts:2310-2314`) now passes on only the paths for which `within(work, resolve(p))` holds. `work` is `this.workDir`, which is spelled from `repoLibrary(this.repo).root` (`run.ts:1012`), and that root is never made real (`library.ts:270ff`). The inputs it receives are REAL paths (`prepareFiles`: `out.inputs.push({ path: real, … })`, `run.ts:1840`). When the library's path has a symbolic link in it (a case R70 supports: see the comment on `realOrNearest`, `fs/inside-library.ts:32-35`), every stored file fails the spelling test. FR-837's five sites (`:2201`, `:2286`, `:2456`, `:2554`, `:2662` in the design's numbering) then hand the helper an empty list.
- **Consequence.** In the normal path the copy still goes a moment later, through the new (b) or (c) (the item's own `files` are spelled from the work folder, so they pass). But:
  - the removal moves from inside the store's turn, before OCR and viewing copies are queued (R896 1, the order FR-837 was built for), to after the item has returned;
  - when a stop comes before (b) or (c) runs, the stored copy is no longer removed at once (overwritten if a destruction is in progress) and waits for the plain `cleanup`. Example: the group store falls back to item by item, item 1 is stored, item 2 meets a full disk or the lock. `flushInner` rethrows, `flush` skips its drop loop, and item 1's copy stays until the batch's end. Before this change FR-837 had already removed it.
- **Evidence.** Probe `zz-probe-FR849-symlink.test.ts` (now removed) wrapped `dropStoredCopies` and recorded which method called it and with how many paths. It imported an archive of two PDFs, once into a library at its real path and once into the same library reached through a symbolic link. Log `FR849-rev-probe1-symlink.log`:
  - real path: `[{by: dropStored, n: 1}, {by: dropStored, n: 1}]`;
  - through the link: `[{by: dropStored, n: 0}, {by: dropItemCopies, n: 1}, {by: dropStored, n: 0}, {by: dropItemCopies, n: 1}]`.
  - With the R918 5 filter taken out (mutation O1, log `FR849-rev-30-O1-probe-symlink.log`), the linked library again shows `dropStored` with n = 1, as at base.
- **Fix.** Product code plus a test. The filter must accept a path that lies, by its spelling, inside the work folder as spelled OR inside the work folder's real path. That real path is computed once, from the work folder (never from the person's path), for example right after `ensureWorkDir` makes the folder. The rule "no system call on a person's file" still holds. A test is needed with the library root behind a symbolic link (the probe's set-up), asserting that `dropStored` hands the stored entry to the helper. It could use the existing harness with a `before` or `after` hook that shows the file gone before the item returns.

### I2 — Important — The catch in `dropItemCopies` has no test; the design's T13 cannot catch it, and the report says it does
- **What is wrong.** Mutation F8 (the catch at `run.ts:2342-2344` made to rethrow) passes all 40 tests of `fr837-bulk-copies.test.ts` (log `FR849-rev-11-F8.log`) and all 5 of `failure-cause.test.ts` (log `FR849-rev-12-F8-failurecause.log`).
  - T13 makes `rm` fail, but the helper swallows that itself, and `realpath` in the loop has its own `.catch`.
  - `failure-cause.test.ts` has no work folder, so `dropItemCopies` returns before it reads `item.files`.
- The report (deviation 7) calls T13 "a guard against letting an error out". It is not. The builder ran only F2, F4 and F6a of the design's ten mutations.
- **Evidence that the guard matters and can be tested.** Probe `zz-probe-FR849-throwing.test.ts` (now removed) used an archive-style item in a batch WITH a work folder, whose `files` getter throws from its second read. At head the batch finishes (log `FR849-rev-probe3-throwing.log`). Under F8 it ends `failed` (log `FR849-rev-29-F8-probe.log`).
- **Fix.** Tests only: add that probe's case to the FR-849 `describe` blocks (state `finished`, the item stored, nothing unhandled).

### I3 — Important — Nothing tests that every one of an item's files goes; only the first is ever checked
- **What is wrong.** Mutation O5 hands the helper only `paths.slice(0, 1)`, and all 40 tests still pass (log `FR849-rev-23-O5.log`). Every FR-849 test item has exactly one file. A Zotero Web item with two attachments that is a duplicate, failed, unchanged or deleted here is reachable. The ruling says "an item's own work-folder files go".
- **Evidence.** Probe `zz-probe-FR849-multifile.test.ts` (now removed): a duplicate item with two files in the work folder. At head both are gone when the scan asks for the next item (log `FR849-rev-probe2-multifile.log`). Under O5 the second file is still there (`{"b":false,"b-extra":true}`, log `FR849-rev-28-O5-probe.log`).
- **Fix.** Tests only: add a two-file item at a final outcome other than "stored" (the probe's case, or a Zotero Web item with two attachments).

### M1 — Minor — T15 never runs a drop on the held place
The lock comes in c's `before` hook. By then b's drop has already run, and c is never decided. So `cutAtLock` and the helper's behaviour on the held place are never exercised. Everything T15 asserts also holds at the base, where the lock removes the whole folder.
- Mutation F10b (the `cutAtLock` return removed) passes `fr837-bulk-copies.test.ts` (log `FR849-rev-17-F10b.log`).
- F9c (a drop also on the throw path, without `cutAtLock`) passes `fr825-bulk-lock.test.ts` (log `FR849-rev-18-F9c-lock.log`).

The design accepted that `cutAtLock` has no behaviour test, so this is Minor. But T15's description in the design ("catches a drop that throws on the held place") is not what it does. A lock taken inside the drop (in a `beforeRm` hook on b's file) would exercise it. Tests only.

### M2 — Minor — The owner check can be done on the spelled path and no test notices
Mutation O3 looks the owner up by `p` instead of the real path, and all 40 tests pass (log `FR849-rev-21-O3.log`). On this machine `p` equals the real path. In a library reached through a symbolic link the guard would then never match. It is reachable only when two items name one work file, which no adapter does today (design Q "Can two items name one work-folder file today? No"). Tests only (T9 with a library behind a symbolic link), or accept it.

### M3 — Minor — The builder's process
- Only three of the ten section-F mutations were run (F2, F4, F6a). F8's claimed catcher was never checked; see I2.
- The report's own slips (three test commands sent at once, a run moved to the background, the install log in the wrong folder) are as it says. None of them changes the result: I re-ran `fr837-bulk-copies.test.ts` alone at head, 40 passed (log `FR849-rev-0-head.log`). `pnpm run typecheck` passes (log `FR849-rev-typecheck.log`).

### The builder's deviations, each checked
1. **`dropItemCopies(item)` instead of `(files, key)`: harmless and better.** The read of `item.files` is inside the `try`. That the design's signature fails `failure-cause.test.ts` is credible: that file's batch has no work folder only from the drop's point of view, while the design's call site would read `item.files` before the method.
2. **F1 now counts distinct paths.** A stored entry whose removal failed is tried again at its final outcome. I checked the second attempt: it goes through the same helper and the same checks, and it overwrites only when a destruction is in progress. It is harmless, and it even overwrites a copy the first try left. Assertion F1 is weaker (it no longer pins one attempt per entry), but nothing depends on the exact count.
3. **T9 asserts the line's reason, not the note.** Correct: a `failed` line carries no notes (`importItem`, `dropped[0].reason`).
4. **T15 asserts the lock's path, not the sentence.** Acceptable; the same as `bulk-abandon.test.ts`. See M1 for what T15 does not exercise.
5. **T10 and T16 look at the batch's own removal.** Acceptable. `atEnd` takes the last `rm` of the batch folder, and `cleanup` is that call when there is no lock. The single download request asserted in T10 keeps it from passing with nothing downloaded.
6. **T11 suspends instead of pausing.** Acceptable: only a suspend unpacks again on resume.
7. **T2, T8, T13 passed at the base.** T2 and T8 are real guards (they catch F6b and F7a). T13 is not; see I2.
8. and 9. **Process.** See M3.

## The attacks (section 3 of the task)
- **(a) A person's file removed or overwritten:** not found.
  - Folder, Zotero Local and Calibre item files lie outside the work folder by spelling. The R918 5 filter stops them before any system call (OWN3 catches O1, O2 and F10). The helper refuses them again by real path (T12 and D1 catch F7b).
  - A symbolic link swapped in for a work file: the real path leaves the work folder (T8 catches F7a).
  - A hard link a person made to an unpacked entry is zeroed during a destruction. That is FR-837's accepted case (R906 6), not made new here.
- **(b) A file removed while it is read:**
  - A final entry is returned only after every read of the item has ended. Reads given up become stops (`itemError`, `run.ts:1497-1520`), and no drop runs on a throw.
  - Reads given up in an earlier run are skipped through `sourceFolderOutstanding` (T16 catches F5 and O8).
  - OCR and viewing copies read the stored asset (`startProxies`, `run.ts:2361`; `ocr` only queues, `:2453-2464`).
  - The flush drop runs after `serialStore` returns (F2b is caught by T7, U1, UN1, MO1 and T9).
- **(c) A readable copy without a known bound:** none new. FR-855's residuals stay as listed. I1 widens them in a library reached through a symbolic link, where a stop now leaves a stored copy to `cleanup`; it is still bounded by the batch's end.
- **(d) Crash safety:** no library change is made. A copy is removed only under `.tmp`, and a crash at any point leaves the folder to the next start's sweep. R26 is untouched.
- **(e) Something now fails or hangs:**
  - A lock: T15, and `fr825-bulk-lock.test.ts` under F9b and F9c (logs `-15-`, `-18-`).
  - An error in the drop: swallowed at head (probe 3).
  - Two batches use separate `batch-<id>` folders.
  - A resumed run of the same batch cannot start while the old run is still in its drop loop: the run is still active.
  - Not proven, and noted for the coordinator: on Windows, a shred in flight at the very moment of the lock could keep `holdPlace`'s `rmSync` from removing the folder (`tmp-registry.ts:34-45`, "a file a writer holds open cannot be removed"). FR-837 already had this moment. FR-849 adds more such moments (any final outcome during a destruction). It could not be tried here.

## Mutation table

Each was applied alone to `packages/library/src/import/bulk/run.ts`, run, and restored with `git checkout --`.

| # | mutation | test file run | caught? | by |
|---|---|---|---|---|
| F1 | remove (b), the run-loop drop | fr837-bulk-copies | caught | T1, T3, T14, T4, T5, T6, T10 (log -1-F1) |
| F2a | remove (c)'s drop loop | fr837-bulk-copies | caught | T7 (-2-F2a) |
| F2b | (c)'s loop moved before `serialStore` | fr837-bulk-copies | caught | U1, UN1, MO1, T7, T9 (-3-F2b) |
| F3 | remove (d), the resume drop | fr837-bulk-copies | caught | T11 (-4-F3) |
| F4 | remove the owner check | fr837-bulk-copies | caught | T9 (-5-F4) |
| F5 | remove the outstanding-read check | fr837-bulk-copies | caught | T16 (-6-F5) |
| F6a | helper replaced by plain `fsp.rm` | fr837-bulk-copies | caught | T3 (-7-F6a) |
| F6b | helper replaced by `shredPath` always | fr837-bulk-copies | caught | T2 (-8-F6b) |
| F7a | `shredPath(realpath)` without the helper (spelling filter kept) | fr837-bulk-copies | caught | T2, T14, T8 ×2 (-9-F7a) |
| F7b | as F7a, the spelling filter also removed | fr837-bulk-copies | caught | D1 ×2, OWN1 ×2, OWN2, T2, T14, T8 ×2, T12 ×4, OWN3 (-10-F7b) |
| F8 | the drop's catch rethrows | fr837-bulk-copies; failure-cause | **NOT caught** | none (-11-F8, -12-F8-failurecause); caught by probe 3 (-29-F8-probe). Finding I2 |
| F9 | drop on every `item()` return, null included (`.finally`) | fr837-bulk-copies | caught | U1, UN1, MO1, T7, T8 ×2, T9 (-13-F9) |
| F9b | drop also on the throw path only (`.catch` then rethrow) | fr837-bulk-copies; fr825-bulk-lock | not caught (expected: the guards hold) | (-14-F9b, -15-F9b-lock) |
| F9c | F9b and no `cutAtLock` return | fr825-bulk-lock | not caught (expected) | (-18-F9c-lock) |
| F10 | `cutAtLock` return and spelling filter removed in `dropItemCopies` | fr837-bulk-copies | caught | OWN3 (-16-F10) |
| F10b | only the `cutAtLock` return removed | fr837-bulk-copies | not caught (expected, design F10; see M1) | (-17-F10b) |
| O1 | R918 5 filter removed from `dropStored` | fr837-bulk-copies | caught | OWN3 (-19-O1) |
| O2 | spelling filter removed from `dropItemCopies` only | fr837-bulk-copies | caught | OWN3 (-20-O2) |
| O3 | owner looked up by the spelled path | fr837-bulk-copies | **NOT caught** | none (-21-O3). Finding M2 |
| O4 | run-loop drop also for a queued item (`if (entry)` removed) | fr837-bulk-copies | caught | U1, UN1, MO1, T7, T8 ×2, T9 (-22-O4) |
| O5 | only an item's first file handed to the helper | fr837-bulk-copies | **NOT caught** | none (-23-O5); caught by probe 2 (-28-O5-probe). Finding I3 |
| O6 | owner check skips unclaimed files too | fr837-bulk-copies | caught | T6, T11, T10 (-24-O6) |
| O7 | flush drops all but the group's first item | fr837-bulk-copies | caught | T7 (-25-O7) |
| O8 | outstanding-read check asked of the work folder instead of the file's folder | fr837-bulk-copies | caught | T16 (-26-O8) |
| O9 | resume drop only for items the adapter did not pass by (`skip`) | fr837-bulk-copies | not caught; equivalent (Zotero Web, the only caller of `skip`, neither downloads nor yields such an item, `zotero-web.ts:1116-1128`) | (-27-O9) |

Slowest test of each file I ran:
- `fr837-bulk-copies.test.ts` at head: Z1, 686 ms (14.0 s in all).
- `fr825-bulk-lock.test.ts`: test "5. the batch's work folder…" (1.1 s of tests in all).
- `failure-cause.test.ts`: no test over the 300 ms threshold (463 ms in all).
- Probes: symlink 710 ms, multifile 607 ms, throwing 549 ms.

## Questions for the coordinator

1. **I1, the spelling filter against a library reached through a symbolic link.**
   - (a) Mend here: the filter also accepts a path inside the work folder's real path, computed once from the work folder. Add a test with the root behind a symbolic link.
   - (b) Take the filter back out of `dropStored` (R918 5 undone) and list it.
   - (c) Accept it: the copy still goes at (b) or (c).

   **Recommend (a).** It keeps R918 5's promise (no system call on a person's file) and FR-837's order. It is about three product lines.
2. **I2 and I3, the untested guards.**
   - (a) The builder adds the two probes' cases as tests (throwing `files` in a batch with a work folder; a two-file item at a final outcome) and runs section F again in full.
   - (b) List them.

   **Recommend (a).** Tests only, about 60 lines.
3. **M1, T15.**
   - (a) Add a lock taken inside the drop (a `beforeRm` hook on b's file) and assert state, nothing unhandled, and no mark under `.tmp`.
   - (b) Leave it as the design accepted.

   **Recommend (a)** if the builder is already reworking the tests for question 2; otherwise (b).
4. **The Windows case at the lock** (attack (e), not provable here).
   - (a) Add it to FR-825's Windows note as "also a shred by FR-837 or FR-849 in flight".
   - (b) Nothing.

   **Recommend (a).**
5. **After the fixes.**
   - (a) A second look limited to the I1 mend and the new tests.
   - (b) A full new review.

   **Recommend (a).**
