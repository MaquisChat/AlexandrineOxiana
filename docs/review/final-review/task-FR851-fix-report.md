# FR-851: the fixer's report (rulings R919 on the adversarial review)

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-837`, branch `fr-851-overwrite-guard`.
At the start, HEAD was 0694459 and `git status --short` was empty.
**Head now: fdc2385.** It has two commits on 0694459:
- 617709c is the product mend (Q-B) and its test.
- fdc2385 holds the tests only (Q-D).

Nothing was pushed, nothing was stashed, and nothing under `docs/` was touched. No sentence a person sees was added or changed.
Logs are in `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/b27/` and are named `FR851-fix-*.log`. Paths below are under `packages/library/src/` unless written in full.
All the tests are in `fs/fr851-overwrite-opens-what-was-checked.test.ts`.

## Per ruled point

### Q-B (b): a walked folder whose name is gone ends its walk without an error (product change, test first)
- **Test NF13** (the reviewer's probe P3, rebuilt).
  - Set-up: `shredPath(<aside>)`, where `<aside>/F` holds `x.bin` and `y.bin`. After the `rm` of F's first child, another program removes `F`. The hook calls `rmSync(F, { recursive: true })` at `afterRm`.
  - Assertions: the hook fired; `shredPath` resolves; `<aside>` is gone.
- **Seen failing at 0694459** for the right reason: `expected 'ENOENT' to be 'resolved'`. The test asserts the error's code, so the log shows the ENOENT from `folderStill` (`FR851-fix-1-red.log`).
- **The mend** is in `fs/shred.ts`, `shredPath`'s folder loop. The call `folderStill(path, st)` is now in a try/catch. When the error's code is ENOENT, the function returns: that folder's walk ends, without an error and without the folder's own `rm`, because a missing name follows nothing. Any other error is thrown again as before. A name that is now something else still throws `NotTheCheckedFile("folder")`. `overwriteEach` already stopped a folder on any refusal without throwing, so it is unchanged.
- **After the mend:** the file passed 14 of 14 (`FR851-fix-2-green.log`).
- **Mutations:**
  - ENOENT mutation: the return removed, which is the state at 0694459. NF13 fails with `expected 'ENOENT' to be 'resolved'` (`FR851-fix-mut-ENOENT.log`).
  - Boundary mutation: the mend widened so that every refusal ends the walk. NF4 and NF14 fail, so the "refused as built" part is pinned (`FR851-fix-mut-BROAD.log`).

### Q-D (a): the tests to add
Each test was run at the new head and passes. Each mutation was made alone in `fs/shred.ts`, the file was run, and the mutation was undone with `git checkout -- packages/library/src/fs/shred.ts`. `git status --short` then showed only the test file, which was not yet committed at that point. Every catch was by an assertion, not by a time-out.

| Ruled item | Test | What it asserts | Mutation it caught (log) |
|---|---|---|---|
| F1, `shredPath` (probe P1) | NF14 | `<aside>/F/{x,y}.bin`. After the `rm` of F's first child, `<aside>` is swapped for a symbolic link to a person's folder `P` that holds a real `F/x.bin` and `F/y.bin`. Asserts: the hook fired; it rejects with `NotTheCheckedFile`, kind "folder"; both of the person's files are present and identical (bytes, size, mtime, inode). | M-13 (`folderStill` checks only `isDirectory()`): fails with `expected false to be true`, because the person's files are gone (`FR851-fix-mut-M13.log`) |
| F1, the sweep's `overwriteEach` (probe P2) | NF15 | `removeStaleEntry(<set-aside entry>)` with `F/{x,y}.bin`. At `afterClose` of the first file, the entry is swapped for a link to `P`, which holds a real `F`. Asserts: it resolves; both of the person's files are present and identical; the entry's name is gone. | M-13: the person's files changed (`FR851-fix-mut-M13.log`) |
| F3, the seam comes first | NF16 | `shredSeams.failFor` matches X, then `openForOverwrite(X, its own lstat)`. Asserts: it rejects with the seam's error (not `NotTheCheckedFile`); the wrapped `open` was called 0 times; X is identical. `shredSeams.failFor` is cleared in `afterEach`. | M-12 (the seam moved after `openChecked`, with the handle closed before the throw): fails with `expected 1 to be +0` (`FR851-fix-mut-M12.log`) |
| F4, the device half of the compare | NF17 (skipped on Windows) | `openForOverwrite(X, { dev: lstat.dev + 1n, ino: lstat.ino })`. Asserts: it rejects with kind "other"; X is identical; opens > 0 and opens = closes. | M-16 (`true \|\| st.dev === id.dev`): the open resolved (`expected true to be false`) (`FR851-fix-mut-M16.log`) |
| F4, the open's flags | NF18 (skipped on Windows) | The mock now records the flags of each `open`. The test checks the opens made by `shredPath`, by a direct `openForOverwrite` and by the sweep's overwrite (`removeStaleEntry`): exactly one each, in that order. Each open's flags are a number, its access mode is `O_RDWR`, and the `O_NOFOLLOW` and `O_NONBLOCK` bits are set. | M-17 (O_NONBLOCK dropped): `expected +0 to be 2048` (`FR851-fix-mut-M17.log`). M-1 (O_NOFOLLOW dropped): `expected +0 to be 131072`, also caught by NF1 (`FR851-fix-mut-M1.log`) |
| F5, NF3 | NF3 now also asserts `kind === "other"` | The open through the swapped middle folder is refused by the identity compare. | KIND (`openChecked`'s mismatch thrown as kind "link"): NF3 fails with `expected 'link' to be 'other'`. NF2, NF10 and NF17 fail too (`FR851-fix-mut-KIND.log`) |
| F5, NF9 | NF9's first destruction now asserts that the rejection is `instanceof NotTheCheckedFile` with `kind === "other"`. The error reaches `destroyRaw`'s caller unchanged. | The guard's own refusal, not some other failure. | CLASS (`shredPath`'s `expect` mismatch throws a plain `Error` with the same message): only NF9 fails, with `expected Error: … to be an instance of NotTheCheckedFile`. Before this change NF9 passed under this mutation, because it asserted only a rejection (`FR851-fix-mut-CLASS.log`) |

No existing assertion was weakened or removed. The two lines the diff shows as removed in the test file are its import lines, which now also import `rmSync`, `constants` and `shredSeams`. The mock's wrapped `open` now also pushes `{ path, flags }` onto a list. That list is cleared in `beforeEach`. Nothing else in the mock changed.

### Q-C (a), in part: the library test files that mock `node:fs/promises` or `node:fs`
I searched with `grep -l` for `vi.mock(` or `vi.doMock(` of `node:fs` or `node:fs/promises`, across lines. It found 26 files.
- The builder's report or the review lists 10 of them as run on this branch.
- The other 16 were run here, one file at a time. **All pass.**
- The 16 are: `repo/linked-file`, `repo/io-append`, `registry-notice`, `registry-race`, `lock`, `import/zotero-sync-settings.processes`, `import/zotero-dry-run-journals`, `import/watch-settings`, `import/bulk/disk-full`, `import/approved-folders`, `fs/source-wait`, `fs/atomic`, `extract/zip`, `export/project-export-read-fails`, `device-and-old-copies`, `asset-content-open`.
- None failed. Counts are in the table below.

### Q-A, and the accepted deviations
Q-A needs nothing from the fixer: the coordinator writes it into the build's notes. Nothing was done for it, and nothing was done for the builder's deviations, which the rulings accept.

## The product lines changed, in words
One place, `fs/shred.ts`, `shredPath`'s folder loop: 7 lines in, 1 out, of which 1 line is a comment. The re-check of the walked folder before each child now ends that folder's walk quietly when the folder's name is gone (ENOENT). Every other error, and a name that is now something else, is refused as before.
- No library mutation was added or reordered.
- The txn marker (R26) and the audit paths are unchanged.

## Test results (at head fdc2385; each file alone, in the foreground, nice -n 10, verbose reporter)
The logs are named `FR851-fix-run-<file>.log`. The typecheck, `pnpm --filter @ao/library typecheck`, exits 0 (`FR851-fix-typecheck.log`).

| File | Result | Duration | Slowest test |
|---|---|---|---|
| fs/fr851-overwrite-opens-what-was-checked | 19 passed | 3.70 s | NF9, 192 ms |
| fr837-working-copies | 25 passed | 6.21 s | E3, 2086 ms |
| import/bulk/fr837-bulk-copies | 20 passed | 12.36 s | A1, 847 ms |
| capture/fr837-capture-copies | 4 passed | 4.14 s | F2, 541 ms |
| fr834-destroy-ends-jobs | 27 passed | 31.32 s | "13. a job held in its finish step…", 4162 ms |
| fr834-review-fix | 25 passed | 64.24 s | P7, 7076 ms |
| retention | 23 passed | 5.24 s | "also destroys its media proxies, trashed copies…", 365 ms |
| retention-closing | 10 passed | 4.51 s | "the close comes while the step's fresh backup is held…", 351 ms |
| retention-plan-stale | 14 passed | 4.97 s | "the backups are read again on the next attempt…", 279 ms |
| retention-old-copies | 41 passed | 13.97 s | M4, 2147 ms |
| retention-confirm | 3 passed | 2.32 s | "an amendment the app records…", 134 ms |
| retention-ocr-pending | 5 passed | 2.54 s | "the entries of the destroyed originals…", 145 ms |
| retention-plan-review | 5 passed | 2.75 s | "three sources, the third made stale…", 239 ms |
| destruction-reading | 4 passed | 2.23 s | "what destroyRaw writes today…", 190 ms |
| integrity-confirm | 5 passed | 2.55 s | "a real finding is still reported…", 163 ms |
| index/destroyed-text-files | 14 passed | 35.77 s | "a destruction overtakes the pass, then the pass is aborted…", 10228 ms |
| index/destroyed-text-overtaken | 10 passed | 14.57 s | "the wait is bounded…", 10281 ms |
| index/destroyed-text | 26 passed | 30.48 s | "a destruction inside the pass…", 10237 ms |
| repo/damaged-project | 19 passed, 1 skipped | 5.10 s | R798 8, 403 ms |
| export/retention-r147 | 37 passed | 17.82 s | "the fresh backup was refused…", 3679 ms |
| export/retention-restore | 9 passed | 6.90 s | "the copy removes the original's backup only while holding…", 1738 ms |
| export/retention-check-unmade | 1 passed | 2.86 s | its single test, 321 ms |
| export/backup-r138 | 20 passed | 5.63 s | R2-I1, 453 ms |
| export/backup-manifest-d15 | 13 passed | 6.27 s | "a restore: the backup is known as its project's again…", 1643 ms |
| export/backup-state-closing | 6 passed | 3.02 s | "a missing manifest is rebuilt in memory only…", 112 ms |
| export/closed-reads | 3 passed | 3.35 s | "of a library already closed…", 147 ms |
| export/project-export-anchors-locked | 2 passed | 3.40 s | "waits and tries again…", 198 ms |
| export/restore-governed | 77 passed | 22.67 s | "a copy of a backup kept elsewhere is restored…", 1606 ms |
| export/restore-lock-state | 15 passed | 5.47 s | "a lock at each opening of the restore…", 403 ms |
| repo/txn-temp-sweep | 11 passed | 2.32 s | "a second original copied into…", 95 ms |
| repo/txn-temp-sweep-unit | 2 passed | 1.13 s | "a named folder that resolves outside…", 14 ms |
| worker-client | 30 passed, 2 skipped | 6.35 s | "rejects and kills the worker when it is not ready in time", 1232 ms |
| import/zotero-web | 99 passed | 14.28 s | R196 (b), 751 ms |
| repo/txn-completion | 9 passed | 2.01 s | "a plain project: a created line…", 56 ms |
| repo/rollback-rerun | 30 passed | 60.97 s | "3 steps, the file there with original bytes at the start", 7677 ms |
| repo/rollback-own-writes | 14 passed | 3.31 s | P1, 154 ms |
| repo/rollback-hand-put | 42 passed | 5.00 s | "a copied file (completion line), changed by hand…", 164 ms |
| repo/close-guard | 942 passed | 69.91 s | "the reviewer's probe: write d/f, trash d…", 211 ms |
| repo/review-held | 70 passed | 12.13 s | "50 held: the next is not kept…", 1077 ms |
| seams-inert | 10 passed | 4.57 s | "confirmationSeams.onRun is called…", 72 ms |
| repo/repo | 63 passed | 5.88 s | "pseudonymizes handles in every file and folder name", 173 ms |
| import/bulk/bulk-abandon (the review's) | 50 passed | 22.48 s | "a 200-item run leaves no abort listener behind…", 4987 ms |
| export/backup-read-fails (the review's) | 1 passed | 2.61 s | its single test, 187 ms |
| repo/linked-file (Q-C) | 9 passed | 0.54 s | "nothing at the path is missing", 6 ms |
| repo/io-append (Q-C) | 4 passed | 3.43 s | "a line the disk cuts short fails…", 842 ms |
| registry-notice (Q-C) | 7 passed | 1.21 s | "a damaged list is kept aside…", 19 ms |
| registry-race (Q-C) | 5 passed | 1.24 s | "a list that keeps changing under the writer…", 19 ms |
| lock (Q-C) | 21 passed | 2.52 s | "the library still opens, and the writable open's sweep removes it", 52 ms |
| import/zotero-sync-settings.processes (Q-C) | 12 passed | 19.21 s | "the review's probe: two changes for two libraries…", 5818 ms |
| import/zotero-dry-run-journals (Q-C) | 4 passed | 10.14 s | "an item known only to the oldest batch…", 3580 ms |
| import/watch-settings (Q-C) | 9 passed | 2.76 s | "a passing I/O error…", 63 ms |
| import/bulk/disk-full (Q-C) | 21 passed | 8.61 s | "under the files' size plus the margin…", 622 ms |
| import/approved-folders (Q-C) | 7 passed | 1.38 s | "missing on a fresh folder…", 12 ms |
| fs/source-wait (Q-C) | 15 passed | 2.68 s | "a copy silent for SOURCE_STALL_MS…", 127 ms |
| fs/atomic (Q-C) | 25 passed | 1.33 s | "a missing source with a decode that throws…", 52 ms |
| extract/zip (Q-C) | 11 passed | 0.63 s | "ENOSPC while an entry is written…", 30 ms |
| export/project-export-read-fails (Q-C) | 4 passed | 2.79 s | "a lock at the first opening of a file's decryptStream…", 138 ms |
| device-and-old-copies (Q-C) | 18 passed | 1.47 s | "two changes at once both land", 17 ms |
| asset-content-open (Q-C) | 3 passed | 2.27 s | "EACCES: not reported as missing…", 71 ms |

Every file passed; none failed. The longest single tests are the same bounded waits the builder named: the three `index/destroyed-text*` tests at about 10.2 s and `rollback-rerun` at 7.7 s.

## Ruled but not done
Nothing. The whole library suite and the library-service suite are the coordinator's, in the full verification of the join (Q-C), and were not run here.

## Uncertain
- **NF18 shows the flags, not what they do.** It shows the flags handed to `open`, as far as a mock can show them. It does not show that the open does not wait on a FIFO: on Linux, an `O_RDWR` open of a FIFO does not wait either way (review F4).
- **NF17 uses a made-up device number.** It changes the device number of the identity handed in, not that of a real second device. This is the most a single machine can show.
- **The kind-label mutation is not unique to NF3.** The mutation used to show NF3's new assertion (the mismatch labelled "link") is also caught by NF2, NF10 and NF17. No mutation was found that only NF3's kind assertion catches.
- **Windows was not run.** The tests marked `skipIf(win)` (NF14 to NF18, apart from NF16) did not run on Windows, and no Windows run exists.

## Worktree state
- `git status --short` is empty at fdc2385.
- These are my scratch files in the scratchpad folder `b27/`:
  - the scripts `fr851-fix-mutate.py`, `fr851-fix-run.sh` and `fr851-fix-parse.py`;
  - the `FR851-fix-*.log` logs.
