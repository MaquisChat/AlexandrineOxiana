# FR-849, third fix round (Ruling R921): report

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-833`, branch `fr-849-bulk-copies`. Start: head 26f0aeb, `git status --short` empty. End: head **9e76f35** (one commit), `git status --short` empty. Only `packages/library/src/import/bulk/fr837-bulk-copies.test.ts` changed (85 lines added, 14 removed). No product code changed. Nothing pushed.

Logs are in `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/b27/`. My mutation helper is `fr849fix3-mut.py` in the same folder. It holds the third look's definitions of REALONLY, AFTERCALL, WITHINREAL and SPELLED, copied from that look's `fr849look3-mut.py`. Each mutation was applied alone to `run.ts`, the test file was run alone, and `run.ts` was restored with `git checkout --`.

## Ruled points

| point | test | what it asserts | mutation, failing assertion | log |
|---|---|---|---|---|
| 1 (TL-1 a) | **T16LS**, a new mode of the T16 loop | T16 in a library reached through a symbolic link, with the given-up read registered under the download folder's SPELLED path. The download is still there when the batch's end removes the work folder. No call is made on the download after the read is registered (point 2). | REALONLY: only T16LS fails, at line 1691, `expect(inAtt).toEqual([…survey.bin])`, with `expected [] to deeply equal [ 'zotero-web/22222KM4/survey.bin' ]` | `FR849-fix3-REALONLY.log` |
| 2 (TL-2 a) | **T16, T16L, T16LS** (strengthened) | After the read is registered, no `realpath`, `lstat`, `stat`, `open` or `rm` is made on the download under either spelling. The test records every call on a path that ends in `zotero-web/<att>/survey.bin`, which covers both spellings. A new assertion checks that the read was in fact registered. | AFTERCALL: all three fail at line 1692, `expect(onDownload).toEqual([])`, with `expected [ Array(1) ] to deeply equal []`. The recorded call is `realpath …/Lib/.tmp/batch-…/zotero-web/22222KM4/survey.bin`. | `FR849-fix3-AFTERCALL.log` |
| 3 (TL-3 a), P3 | **T10L**, a new mode of the T10/T16 loop | T10 in a linked library, using the real Zotero Web adapter: the download is gone before the batch's end removes the work folder. | WITHINREAL: line 1693, `expect(inAtt).toEqual([])`, with `expected [ 'zotero-web/22222KM4/survey.bin' ] to deeply equal []` | `FR849-fix3-WITHINREAL.log` |
| 3 (TL-3 a), P4 | **ZIPL**, in a new describe at the end of the file | Uses the real `folderAdapter`. The library and the person's folder are each reached through a link, and the folder holds `own.pdf` and `c.zip` [a.pdf, b.pdf (a's bytes), c.pdf]. The batch finishes with one duplicate. The archive's folder is spelled through the library's link. The duplicate's unpacked copy is gone before the archive's folder is removed. After its group is stored, no realpath, lstat, stat, open or removal is made on the person's file under either spelling. The person's file keeps the same bytes, inode, size and modification time. | WITHINREAL: line 1896, `expect(atArchiveEnd).toEqual([])`, with `expected [ 'b.pdf' ] to deeply equal []` | `FR849-fix3-WITHINREAL.log` |
| 3 | T1L | Left as it was, as ruled. It still fails under WITHINREAL (line 1788). | | `FR849-fix3-WITHINREAL.log` |

Point 4 (TL-4): accepted, nothing done. Point 5: no product code changed.

## One change to the existing T16 and T16L setup (please check)

The ruled check of point 2 failed at head when the read was registered where T16 and T16L used to register it, at the `mkdir` of the download folder. The log is `FR849-fix3-head.log`, with `stat …/zotero-web/22222KM4/survey.bin`. The cause is the Zotero Web adapter itself: it makes its own `fsp.stat(got.path)` of the finished download before it yields the item (`zotero-web.ts:1180`). That call is the adapter handing the file over, not the drop. The probe P2 recorded only `realpath`, so it never saw this call.

To keep the ruled wording ("after the read is registered") exact, the three abandoned modes now register the read at that `stat` of the download. This is still before the item is yielded, so the names of T16 and T16L stay true. The adapter's `stat` itself is not recorded, and every later call on the download is recorded. Nothing else in the setup changed. No assertion was removed or weakened: the old assertion that the download is "still there" stands, and a new assertion checks that the read was registered.

To show that the old coverage still holds, I ran the look's SPELLED mutation once (not ruled). T16L still catches it at line 1691, `expected [] to deeply equal [ 'zotero-web/22222KM4/survey.bin' ]` (`FR849-fix3-check-SPELLED.log`).

## Test results at 9e76f35 (each file run alone, at nice -n 10)

- `src/import/bulk/fr837-bulk-copies.test.ts`: 52 passed (49 before, plus T16LS, T10L and ZIPL). Duration 20.1 s. The slowest test is MO1 (FR-837 R912 2) at 878 ms. The new and changed tests ran in: T16 201 ms, T16L 172 ms, T16LS 289 ms, T10L 303 ms, ZIPL 284 ms. Log: `FR849-fix3-final-bulk-copies.log`.
- `src/import/bulk/fr825-bulk-lock.test.ts`: 6 passed. Duration 4.2 s. The slowest test is "5. the batch's work folder…" at 510 ms. Log: `FR849-fix3-final-bulk-lock.log`.
- `src/import/zotero-web.test.ts`: 99 passed. Duration 15.1 s. The slowest test is "R196 (b): a FULL run back-fills the sort index…" at 1019 ms. Log: `FR849-fix3-final-zotero-web.log`.
- `@ao/library` typecheck: passes, exit 0. Log: `FR849-fix3-typecheck.log`.

Each mutation run kept all other tests passing: REALONLY 1 failed and 51 passed, AFTERCALL 3 failed and 49 passed, WITHINREAL 3 failed and 49 passed.

## Not done

Everything ruled was done.

## Uncertain

- The registration point of T16 and T16L moved, as described above. If the coordinator wants registration to stay at the `mkdir`, the call check cannot use "after the read is registered" as its window, because the adapter's own `stat` falls inside it. The check would then have to start at the adapter's hand-over instead.
- Vitest grouped the three identical AFTERCALL failures under one printed error block. The list of failed tests in the log names all three tests: T16, T16L and T16LS.
- My own scratch files are `fr849fix3-mut.py` and the logs `FR849-fix3-*.log`. I left them in place.

## git status --short

Empty at 9e76f35.
