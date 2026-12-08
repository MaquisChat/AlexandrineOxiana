# FR-849: the fixer's report (Ruling R919, the FR-849 part of `task-R27-fix-rulings.md`)

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-833`, branch `fr-849-bulk-copies`. Start: 7d11494, with a clean worktree. **Head: cce9ce5** (one commit on top of 7d11494). The branch was not pushed.

Logs are in `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/b27/`, in files named `FR849-fix-*.log`. The mutation helpers in the same folder are `fr849fix-mut.py` (it applies one named mutation), `fr849fix-mut.sh` (apply, run one file in the foreground, restore with `git checkout --`) and `fr849fix-run.sh` (runs one test file).

No sentence a person sees was added or changed. No file under `docs/` was touched. No library change was made, so R26 is untouched: the mend changes which work copies under `.tmp` the run removes, never a governed change.

## Ruling 1: I1 mended (product change, test first)

**Test SL1** ("FR-849 (Ruling R919 1): in a library reached through a symbolic link, FR-837's own removal still runs in the store's turn").
- Set-up: the test's library is replaced by one created under a symbolic link (`<tmp>/via-link -> <tmp>/real-place`). The new helper `useLinkedLibrary()` checks that the root is spelled through the link and that its real path differs. The archive has two entries, a.pdf and c.pdf.
- How it watches the turn: the batch is held in a's store (`hooks.after`, n = 1). While it is held, the test queues a check in the project's store queue (`serialStore`) that reads whether a's unpacked file still exists. The check runs as soon as the batch's store turn ends. That is after FR-837's `dropStored` and before the run goes on to the new drop, which first waits on the disk.
- It asserts: the check finds a's file gone; the batch finishes; both entries are stored; when the scan asks for c, a's file is gone and c's is there.
- Red at 7d11494, for the right reason: log `FR849-fix-1-red.log`, `expected true to be false` at the line `expect(await atTurnEnd).toBe(false)` (1 failed, 44 passed). The file was still there at the turn's end, because the filter passed `dropStoredCopies` nothing.
- Green after the mend: logs `FR849-fix-2-green.log` and `FR849-fix-3-green.log` (45 passed).
- Mutation I1m, the real-path half of the filter taken out again: SL1 fails (log `FR849-fix-mut-I1m-fr837-bulk-copies.log`, the same assertion).

**The product lines changed, in words** (all in `packages/library/src/import/bulk/run.ts`; 5 code lines and 3 comment lines):
- A new private field `workReal` holds the work folder's real path.
- `ensureWorkDir` reads that real path once, right after it makes and secures the folder. It reads it from the folder itself, and falls back to the spelled path when the real path cannot be read.
- In `dropStored`, the filter keeps a path that lies, by its spelling, inside the work folder as spelled OR inside the work folder's real path. Nothing is asked of the path being judged: `within` is purely lexical.
- `dropItemCopies` is unchanged. An item's own `files` are spelled from the work folder, and the ruling names only the one filter.

The test that pins "no system call on a person's file", OWN3, still passes. Under mutation O1 (the filter removed from `dropStored`) it still fails, as it should (log `FR849-fix-mut-O1-fr837-bulk-copies.log`).

## Ruling 2: the review's I2, I3 and M2 as tests; section F in full

All of these are in `packages/library/src/import/bulk/fr837-bulk-copies.test.ts`. The harness's `Entry` gained an optional `extra` (a second file of the item, written beside the first). None of the existing assertions were changed.

| test | what it asserts | mutation it catches (log) |
|---|---|---|
| **TH1** (I2) | An archive entry whose `files` getter throws from its second read, in a batch with a work folder. The batch finishes. The getter was read more than once (the drop asked again). The item is `created` or `needs-review`, with exactly its file's bytes stored. Nothing is unhandled. | F8, the drop's catch rethrows: `expected 'failed' to be 'finished'` (`FR849-fix-mut-F8-fr837-bulk-copies.log`) |
| **MF1** (I3) | Archive [a.pdf, b.pdf with a's bytes plus a second file b-extra.pdf, c.pdf]. b is a duplicate. When the scan asks for c, the files are `{a: false, b: false, b-extra: false, c: true}`. | O5, only an item's first file handed to the helper: b-extra still there (`FR849-fix-mut-O5-fr837-bulk-copies.log`) |
| **T9L** (M2) | T9 run again in a library reached through a symbolic link: two fails with "The same file is already in the project."; one is stored with exactly its file's bytes. T9 is now a loop over plain and linked, and the plain case keeps its name and body. | O3, the owner looked up by the spelled path: `expected [] to have a length of 1 but got +0` (one stored without its file, because two's drop removed it) (`FR849-fix-mut-O3-fr837-bulk-copies.log`) |

All three pass at 7d11494 and at cce9ce5. They are guards, so they were shown to fail under their mutation rather than before the mend.

### Section F of the design, run in full on cce9ce5

Each mutation was applied alone to `run.ts` and run against `fr837-bulk-copies.test.ts` (45 tests). It was then restored with `git -C … checkout -- packages/library/src/import/bulk/run.ts`, and `git status --short` was empty after each. The logs are named `FR849-fix-mut-<name>-<file>.log`.

| # | mutation | caught? | by |
|---|---|---|---|
| F1 | (b), the run-loop drop, removed | caught (10) | T5, T1, T3, T14, T4, T6, T15D, T10, TH1, MF1 |
| F2a | (c)'s drop loop in `flush()` removed | caught | T7 |
| F2b | (c)'s loop moved before `serialStore` | caught (6) | U1, UN1, MO1, T7, T9, T9L |
| F3 | (d), the resume drop, removed | caught | T11 |
| F4 | the owner check removed | caught (2) | T9, T9L |
| F5 | the outstanding-read check removed | caught | T16 |
| F6a | helper replaced by a plain `fsp.rm` | caught | T3 |
| F6b | helper replaced by `shredPath` always | caught (2) | T2, T14 |
| F7a | `shredPath(realpath)` without the helper, spelling filter kept | caught (4) | T2, T14, T8 ×2 |
| F7b | as F7a, with the spelling filter also removed | caught (14) | D1 ×2, OWN1 ×2, OWN2, T2, T14, T8 ×2, T12 ×4, OWN3 |
| F8 | the drop's catch rethrows | **caught (new)** | TH1 |
| F9 | a drop on every `item()` return, null included (`.finally`) | caught (8) | U1, UN1, MO1, T7, T8 ×2, T9, T9L |
| F9b | a drop also on the throw path (`.catch`, then rethrow), `cutAtLock` kept | not caught, as expected (the guards hold) | also not caught by `fr825-bulk-lock.test.ts` (6 passed) |
| F9c | F9b without the `cutAtLock` return | **caught (new)** | T15D: `realpath …/zip-1/c.pdf` made after the lock. `fr825-bulk-lock.test.ts` still does not catch it (6 passed). |
| F10 | `cutAtLock` return and spelling filter removed in `dropItemCopies` | caught | OWN3 |
| F10b | only the `cutAtLock` return removed | not caught, as expected (design F10): no drop runs after the lock at head | none |
| O1 | the R918 5 filter removed from `dropStored` | caught | OWN3 |
| O3 | owner looked up by the spelled path | **caught (new)** | T9L |
| O5 | only an item's first file handed over | **caught (new)** | MF1 |
| I1m | the R919 1 real-path half of the filter removed | **caught (new)** | SL1 |

In F1, T15D fails because without (b) b's drop never runs, so the lock is never taken in it (`lockedAt` stays undefined). This shows that T15D really goes through the drop.

## Ruling 3: T15 gains a lock taken inside the drop (M1)

**Test T15D.** T15 is now a loop over two cases. The `c` case is T15, unchanged in name and assertions. The `drop` case takes the lock inside b's drop, through the `fs/promises` mock's `beforeRm` hook: it fires on the first removal of a `b.pdf` path, which is the removal in b's drop, and awaits `repo.lockProject` there. From the lock on, the test notes every system call the run makes on a path inside its work folder (`onCall`).

It asserts what T15 asserts:
- state `failed`, duplicates 1, failed 0;
- the debug line `bulk import stopped: kind=ProjectLockedError class=ProjectLockedError`;
- no file under `.tmp` holds b's bytes, and no batch folder is left;
- nothing is unhandled.

It also asserts that the lock was taken at `…/zip-1/b.pdf`, and that no system call was made on the work folder after the lock.

- It passes at 7d11494 and at cce9ce5.
- It catches F9c, a drop on the throw path without the `cutAtLock` return (log `FR849-fix-mut-F9c-fr837-bulk-copies.log`). The review recorded that `fr825-bulk-lock.test.ts` let F9c pass.
- It does not catch F10b on its own. At head no drop follows the lock (c's `item()` throws, and a throw drops nothing), so the `cutAtLock` return only matters together with a drop on the throw path. That is the design's F10, accepted there. I found no single-line mutation of the current code that T15D catches alone.

## Rulings 4 and 5
- 4 (the Windows note to FR-825's entry): the coordinator's. Nothing done here.
- 5 (the second look, limited to the I1 mend and the new tests): for the coordinator.

## Test results (each file alone, in the foreground, at nice 10; logs `FR849-fix-<n>-….log`)

| file | result | duration | slowest test |
|---|---|---|---|
| import/bulk/fr837-bulk-copies.test.ts (final run at cce9ce5) | 45 passed | 16.5 s | UN2, 896 ms. The new tests SL1, TH1, MF1, T9L and T15D each took under 300 ms. |
| fr837-working-copies.test.ts | 25 passed | 6.1 s | E3, 2084 ms |
| capture/fr837-capture-copies.test.ts | 4 passed | 3.9 s | F2, 534 ms |
| import/bulk/bulk.test.ts | 134 passed | 60.9 s | "keeps a batch tag and a batch collection that the user put to use, and says so", 2935 ms |
| import/bulk/bulk-abandon.test.ts | 50 passed | 22.7 s | "a 200-item run leaves no abort listener behind…", 4788 ms |
| import/bulk/bulk-asked-to-wait.test.ts | 1 passed | 3.9 s | "a 429 with Retry-After 30 is waited out…", 752 ms |
| import/bulk/bulk-closing.test.ts | 2 passed | 4.5 s | "a lookup cut by the client's stop leaves the batch paused…", 1186 ms |
| import/bulk/bulk.scale.test.ts (`--config vitest.scale.config.ts`) | 1 passed | 123.0 s | the scale test, 119925 ms (the import itself took 116200 ms against its bound of 120 s) |
| import/bulk/cancel-saved.test.ts | 4 passed | 3.7 s | "cancels a paused batch with no run from its record…", 561 ms |
| import/bulk/disk-full.test.ts | 21 passed | 6.7 s | "under the files' size plus the margin, the batch stops…", 460 ms |
| import/bulk/failure-cause.test.ts | 5 passed | 3.3 s | none over 300 ms. A verbose run (`--reporter=verbose --slowTestThreshold=0`, log `-20b-`) names "a batch whose run throws > keeps the stopping error's kind…", 209 ms. |
| import/bulk/fr825-bulk-lock.test.ts | 6 passed | 3.8 s | "5. the batch's work folder, with the unpacked entry, is gone…", 539 ms |
| import/bulk/readers-locked.test.ts | 4 passed | 4.1 s | "a lock landing mid-read is the project's locked error…", 774 ms |
| import/bulk/space.test.ts | 18 passed | 8.3 s | "the margin is 10% of the size…", 1796 ms |
| import/bulk/zotero-conflict.test.ts | 41 passed | 18.0 s | "a highlight changed on both sides keeps the researcher's…", 765 ms |
| import/bulk/zotero-gone.test.ts | 26 passed | 15.3 s | "a Zotero deletion marks a highlighted source…", 1069 ms |
| import/device.test.ts (verbose) | 14 passed, 14 skipped | 3.3 s | "FR-A21 (R392): the scan tells its total…", 188 ms |
| import/in-library.test.ts | 34 passed | 8.5 s | "a resumed batch whose folder is now the library's (a link swapped in) is refused", 513 ms |
| import/refman.test.ts | 148 passed | 60.2 s | "Zotero RDF: many items", 27097 ms |
| import/watch.test.ts | 149 passed | 166.7 s | W3 "a change of time alone writes nothing…", 4153 ms |
| import/zotero-dry-run-journals.test.ts | 4 passed | 8.2 s | "an item known only to the oldest batch…", 2400 ms |
| import/zotero-local.test.ts | 85 passed | 40.6 s | Task 58, 3947 ms |
| import/zotero-sync.test.ts | 83 passed | 23.5 s | "a run whose network drops mid-page…", 3485 ms |
| import/zotero-web.test.ts | 99 passed | 15.3 s | "an undone batch's file comes back with its highlights anchored…", 957 ms |
| import/zotero-web-files.scale.test.ts (`--config vitest.zotero-scale.config.ts`) | 1 passed | 295.2 s | the scale test, 292692 ms |
| find/runner.test.ts | 350 passed | 73.9 s | R247 (d), 5397 ms |
| repo/date-zone.test.ts | 4 passed | 3.4 s | "a bulk import's dry run and its real run decide in the same zone", 495 ms |
| repo/source-wait-stop.test.ts | 9 passed | 6.7 s | "watched folder: a copy given up by stopSourceWait…", 659 ms |
| repo/lock-mid-read.test.ts, only `-t "bulk\|seam counts"` (as the builder ran it) | 6 passed, 38 skipped | 13.3 s | bulk.batchReport, 2087 ms |
| `pnpm --filter @ao/library typecheck` | exit 0 | | log `FR849-fix-typecheck.log` |

## Not done, and why
- Nothing ruled was left undone.
- T15D does not catch F10b on its own (see ruling 3). No test was invented for it: at head no drop runs after a lock.

## Uncertain
- SL1 relies on the order of the project's store queue. The check queued behind the batch's turn runs as soon as that turn ends. The run's next drop first waits on the disk (`realpath`), so the check runs before it. In the red run the check saw the file, and in the green runs it saw it gone. A future change that removed the file without any disk wait after the turn would make SL1 pass without the mend; no such path exists today.
- The fallback "a work folder whose real path cannot be read keeps the spelled one" has no test of its own. It is one `.catch(() => dir)`. In that case the filter behaves exactly as at 7d11494.
- `useLinkedLibrary` closes the test's first library and opens a second one in the same test, and `afterEach` closes the second. Every test that uses it passed alone and in the full file.

## State of the worktree
`git -C /home/user/AlexandrineOxiana/.claude/worktrees/fr-833 status --short` is empty at head cce9ce5. The scratch helpers I wrote (`fr849fix-mut.py`, `fr849fix-mut.sh`, `fr849fix-run.sh`) and my logs are left in the scratch folder.
